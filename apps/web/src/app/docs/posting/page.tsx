import Link from 'next/link';
import { Callout, DocTable } from '@/components/doc-blocks';
import { DocArticle } from '@/components/doc-page';
import { getDoc } from '@/content/docs';
import { pageMeta } from '@/lib/metadata';

const slug = 'posting';
const doc = getDoc(slug);

export const metadata = pageMeta({ title: doc.seoTitle, description: doc.description, path: `/docs/${slug}`, absoluteTitle: doc.absoluteTitle });

const EXAMPLE = `{
  "type": "post.due",
  "timestamp": "2027-02-09T09:00:12.000Z",
  "data": {
    "id": "0b6f…",
    "project": { "id": "776c…", "name": "Crumb & Co" },
    "date": "2027-02-09",
    "title": "Warm at six",
    "type": "reel",
    "channel": "instagram",
    "caption": "Every loaf, before sunrise. #sourdough",
    "files": [
      { "url": "https://…", "name": "story.mp4", "mime": "video/mp4", "size": "9:16", "format": "story", "use": "media" },
      { "url": "https://…", "name": "story-thumbnail.jpg", "mime": "image/jpeg", "size": "9:16", "format": "story", "use": "thumbnail" }
    ]
  }
}`;

const VERIFY = `import { Webhook } from "standardwebhooks";

// body: the request body as text, exactly as it arrived.
const message = new Webhook(process.env.OPENPROMO_WEBHOOK_SECRET).verify(body, headers);`;

export default function PostingPage() {
  return (
    <DocArticle slug={slug}>
      <p>
        OpenPromo does not connect to Instagram, TikTok or other networks itself. It hands each finished post to a tool that
        does, such as n8n, Zapier, Make or your own code: one signed message to an address you choose, on the post&apos;s day.
      </p>

      <h2 id="setup">Set it up</h2>
      <ol>
        <li>In your tool, make a flow that starts with a webhook, and copy its address.</li>
        <li>In OpenPromo, open the project&apos;s Calendar, choose Posting, and paste the address. Choose from what time posts go out.</li>
        <li>Choose Send a test. Your tool now knows the fields.</li>
        <li>In your tool, add the step that posts: the caption, and the files whose <code>use</code> is <code>media</code>.</li>
      </ol>

      <h2 id="when">What is sent, and when</h2>
      <p>
        From the time you chose, every few minutes, OpenPromo sends the posts planned for that day that have a finished render
        of their current version. Each post is sent once, also when you move it to another day later. To send it again, open it
        and choose Send now.
      </p>
      <p>
        When you asked a client to approve a post, it waits until they do. You can also hold back every post that no client
        approved. A post that is rendered or approved later the same day is sent then; one that misses its day is not sent by
        itself.
      </p>
      <p>
        A message counts as delivered when your tool answers with a 2xx status within 15 seconds. That means the tool took it,
        not that it was posted. Otherwise it is tried again after 5 minutes, 15 minutes, 1 hour and 3 hours; after that it is
        shown as failed, and the owner gets an email if this install can send them.
      </p>

      <h2 id="message">The message</h2>
      <pre>
        <code>{EXAMPLE}</code>
      </pre>
      <p>
        Links to the files work for 24 hours without signing in, so copy the files rather than the links. A test has the type{' '}
        <code>test</code> and no files.
      </p>

      <h2 id="verify">Check the signature</h2>
      <p>
        Messages are signed as described by <a href="https://www.standardwebhooks.com">Standard Webhooks</a>, which has
        libraries for most languages. The secret is under Posting. Checking it is what stops someone who learns the address from
        posting in your client&apos;s name.
      </p>
      <pre>
        <code>{VERIFY}</code>
      </pre>
      <DocTable
        caption="Headers"
        head={['Header', 'What it is']}
        mono={[0]}
        rows={[
          ['webhook-id', 'The same for every try of one message. Skip a message whose id you have already handled.'],
          ['webhook-timestamp', 'When it was sent, in seconds.'],
          ['webhook-signature', 'v1, then the HMAC-SHA256 of "id.timestamp.body" with the secret (base64 after whsec_), in base64.'],
        ]}
      />

      <Callout title="Your tool runs on your own server?">
        <p>
          Only public https addresses are allowed unless <code>WEBHOOK_ALLOW_PRIVATE_NETWORK</code> is on. See{' '}
          <Link href="/docs/self-hosting">Self-hosting</Link>.
        </p>
      </Callout>
    </DocArticle>
  );
}
