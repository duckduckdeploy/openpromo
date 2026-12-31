/**
 * Development stand-in for HybridAPI (made-up data, documented response shapes).
 *
 *   pnpm --filter @openpromo/api fake-hybridapi        # listens on :4199
 *   HYBRIDAPI_BASE_URL=http://localhost:4199 pnpm dev:api
 *
 * Any key starting with "ha_sk_" (or the older "yep_sk_") is accepted. The server itself is in src/testing/fake-hybridapi.ts.
 */
import { startFakeHybridApi } from "../src/testing/fake-hybridapi";

const fake = await startFakeHybridApi(Number(process.env.FAKE_HYBRIDAPI_PORT ?? 4199));
console.log(`Fake HybridAPI listening on ${fake.url} (made-up data)`);
