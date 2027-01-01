import { lookup as dnsLookup } from "node:dns";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, isIP, type AddressInfo, type LookupFunction, type Socket } from "node:net";
import { checkUrlSync, isPrivateAddress, SsrfError, type GuardOptions } from "./ssrf";

/** Looks a name up and refuses it when any of its addresses is private. What is checked is what gets connected to. */
export function guardedLookup(options: GuardOptions = {}): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    const done = (error: NodeJS.ErrnoException | null, records: Array<{ address: string; family: number }> = []) => {
      if (error) return callback(error, "", 0);
      const refused = !options.allowPrivateNetwork && records.find((r) => isPrivateAddress(r.address));
      if (refused) return callback(new SsrfError("private-address", hostname, `${hostname} resolves to a non-public address`), "", 0);
      if (!records.length) return callback(Object.assign(new Error(`No addresses for ${hostname}`), { code: "ENOTFOUND" }), "", 0);
      if (lookupOptions.all) callback(null, records);
      else callback(null, records[0]!.address, records[0]!.family);
    };
    if (options.resolveHost) {
      options.resolveHost(hostname).then((found) => done(null, found.map((address) => ({ address, family: isIP(address) }))), done);
    } else dnsLookup(hostname, { all: true }, (error, records) => done(error, records));
  };
}

/**
 * The proxy Chrome reads untrusted websites through. Checking an address and then letting Chrome
 * look it up again leaves a gap: a site can answer with a public address first and a private one
 * second. Here the lookup that is checked is the one that is connected to, and it covers what page
 * request interception does not see (popups, workers, WebSockets).
 *
 * Listens on loopback only, and reaches nothing the guard would refuse.
 */
export async function startGuardProxy(options: GuardOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const lookup = guardedLookup(options);

  const server: Server = createServer((req, res) => {
    let url: URL;
    try {
      url = checkUrlSync(req.url ?? "", options);
    } catch {
      return void res.writeHead(403).end();
    }
    const { "proxy-connection": _proxy, ...headers } = req.headers;
    const upstream = httpRequest(
      { host: bare(url.hostname), port: url.port || 80, path: url.pathname + url.search, method: req.method, headers: { ...headers, host: url.host }, lookup },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  const tunnels = new Set<Socket>();
  // https:// and ws(s):// arrive as CONNECT host:port.
  server.on("connect", (req, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    let url: URL;
    try {
      url = checkUrlSync(`https://${req.url}`, options);
    } catch {
      return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
    // The default port is left out of a parsed URL.
    const upstream = connect({ host: bare(url.hostname), port: Number(url.port || 443), lookup });
    let open = false;
    upstream.on("connect", () => {
      open = true;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => (open ? client.destroy() : client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")));
    upstream.on("close", () => client.destroy());
    client.on("close", () => upstream.destroy());
    for (const socket of [client, upstream]) {
      tunnels.add(socket);
      socket.on("close", () => tunnels.delete(socket));
    }
  });

  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  // It never keeps the process alive on its own.
  server.unref();
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of tunnels) socket.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** "[::1]" as a socket address. */
const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "");
