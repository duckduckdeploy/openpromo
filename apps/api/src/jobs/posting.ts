import { sendDuePosts } from "../services/posting";
import { defineJob } from "./queue";

defineJob("posting.send", 1, async (_data, log) => {
  const sent = await sendDuePosts();
  if (sent) log.info({ sent }, "posts handed over for posting");
});
