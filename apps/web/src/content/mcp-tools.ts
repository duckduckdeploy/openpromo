export type McpGroup = 'Account' | 'Projects and brand' | 'Ideas' | 'Creations and renders' | 'Calendar' | 'Library';

export interface McpTool {
  name: string;
  group: McpGroup;
  /** One line: what it does. */
  does: string;
  /** What a call costs, as the server describes it (apps/api/src/mcp/server.ts). */
  cost: string;
}

export const MCP_GROUPS: McpGroup[] = ['Account', 'Projects and brand', 'Ideas', 'Creations and renders', 'Calendar', 'Library'];

/** Every tool of the MCP server, in the order the server registers them. */
export const MCP_TOOLS: McpTool[] = [
  { name: 'whoami', group: 'Account', does: 'The signed-in user and whether a HybridAPI key is connected.', cost: 'Free' },
  { name: 'get_balance', group: 'Account', does: 'Remaining HybridAPI balance, and this month’s spend and limit.', cost: 'Free' },
  { name: 'get_usage', group: 'Account', does: 'This month’s spend by feature, by day and by project, with the 10 latest calls.', cost: 'Free' },
  { name: 'update_agency', group: 'Account', does: 'The agency name and website clients see on approval pages.', cost: 'Free' },
  { name: 'list_projects', group: 'Projects and brand', does: 'Your projects, one per website, and whether each brand profile is ready.', cost: 'Free' },
  {
    name: 'create_project',
    group: 'Projects and brand',
    does: 'Add a website as a project. The site is read in the background (about a minute); poll get_brand until it is ready.',
    cost: 'About $0.10',
  },
  {
    name: 'get_brand',
    group: 'Projects and brand',
    does: 'The brand profile: identity, audience, selling points with their sources, voice, colors, fonts, products and flows.',
    cost: 'Free',
  },
  { name: 'update_brand', group: 'Projects and brand', does: 'Replace the brand profile with an edited copy. Edited fields are kept when the site is read again.', cost: 'Free' },
  { name: 'refresh_brand', group: 'Projects and brand', does: 'Read the website again and rebuild the profile; hand edits are kept unless reset is true.', cost: 'About $0.10' },
  {
    name: 'update_project_context',
    group: 'Projects and brand',
    does: 'Replace the project’s shared notes for agents: campaigns, goals, things to avoid.',
    cost: 'Free',
  },
  { name: 'list_members', group: 'Projects and brand', does: 'Who works on a project, and as what. People are invited in the dashboard.', cost: 'Free' },
  { name: 'list_ideas', group: 'Ideas', does: 'Saved post ideas, newest first, with hook, caption and hashtags.', cost: 'Free' },
  {
    name: 'generate_ideas',
    group: 'Ideas',
    does: 'Write new post ideas from the brand profile, by goal, channel and type, each with the selling points it uses.',
    cost: 'About $0.02 – $0.06',
  },
  {
    name: 'list_templates',
    group: 'Creations and renders',
    does: 'The template gallery: styles for every kind of post and video, with when to use each, its structure, typical price and an example.',
    cost: 'Free',
  },
  { name: 'list_reviews', group: 'Ideas', does: 'Saved Google reviews, each with the part that fits on screen.', cost: 'Free' },
  { name: 'find_business', group: 'Ideas', does: 'Find the business on Google Maps, to read its reviews.', cost: '$0.07' },
  { name: 'refresh_reviews', group: 'Ideas', does: 'Read the best Google reviews of the business.', cost: 'About $0.02' },
  { name: 'create_presenter_video', group: 'Creations and renders', does: 'A photo of a person says a script to camera. Needs the person’s consent, confirmed by you.', cost: 'Free; rendering pays about $0.11 a second spoken' },
  { name: 'create_review_post', group: 'Creations and renders', does: 'An image, carousel or reel that quotes reviews word for word. Not written by AI.', cost: 'Free; rendering a reel pays for voice and music' },
  { name: 'list_creations', group: 'Creations and renders', does: 'Images, carousels, reels, promo videos and tutorials, with status and latest render.', cost: 'Free' },
  {
    name: 'create_creation',
    group: 'Creations and renders',
    does: 'Write a new image, carousel, reel, promo video or tutorial from a template, an idea or a brief. Returns scenes and checks; nothing is rendered yet.',
    cost: 'About $0.03 – $0.10',
  },
  { name: 'get_creation', group: 'Creations and renders', does: 'A creation’s scenes, post caption, checks and renders.', cost: 'Free' },
  {
    name: 'update_creation',
    group: 'Creations and renders',
    does: 'Save edits to a creation: its scenes, style, audio and captions, title or post caption. The checks run again.',
    cost: 'Free',
  },
  {
    name: 'chat_edit_creation',
    group: 'Creations and renders',
    does: 'Change a creation in plain words, such as "make it blue" or "the owl wears glasses". Only what the change touches is made again on the next render.',
    cost: 'About $0.01',
  },
  {
    name: 'render_creation',
    group: 'Creations and renders',
    does: 'Render a creation to files in the background, at its own size or another one; poll get_render.',
    cost: 'Images $0 unless AI pictures are used ($0.04 – $0.20 each). Videos: voice about $0.01 a scene, music $0.08, AI clips about $0.06 – $0.28 a second in standard quality, a few cents a scene in draft',
  },
  { name: 'translate_creation', group: 'Creations and renders', does: 'A copy of a creation in another language, reusing its pictures, clips and music.', cost: 'About $0.02 – $0.05; rendering a video pays for a new voiceover' },
  { name: 'get_render', group: 'Creations and renders', does: 'A render’s status and progress, and when done its output, thumbnail and caption file ids.', cost: 'Free' },
  { name: 'get_calendar', group: 'Calendar', does: 'What is planned to be posted between two days: creations, and ideas not made yet.', cost: 'Free' },
  { name: 'plan_post', group: 'Calendar', does: 'Put an idea or a creation on a day, move it, or take it off the calendar.', cost: 'Free' },
  { name: 'request_approval', group: 'Calendar', does: 'Make a private page where a client approves posts or asks for changes, without an account.', cost: 'Free' },
  { name: 'get_approvals', group: 'Calendar', does: 'The client’s answers: waiting, approved, or changes with a comment.', cost: 'Free' },
  { name: 'list_local_dates', group: 'Calendar', does: 'Holidays and trade days for the project’s country, and its weekly offer.', cost: 'Free' },
  { name: 'update_local_offers', group: 'Calendar', does: 'Set the country, and an offer that repeats every week.', cost: 'Free' },
  { name: 'make_month', group: 'Calendar', does: 'Write an idea and a draft for every free posting day. Gives the price first, and never goes over the price approved.', cost: 'About $0.06 – $0.10 a post' },
  { name: 'render_month', group: 'Calendar', does: 'Render every planned creation that has no current render. Gives the price first.', cost: 'As render_creation, for each' },
  { name: 'list_deliveries', group: 'Calendar', does: 'Which posts were handed to your posting tool, and which failed.', cost: 'Free' },
  { name: 'export_posts', group: 'Calendar', does: 'The finished posts of some days as one zip, with captions and a CSV for scheduling tools.', cost: 'Free' },
  {
    name: 'list_assets',
    group: 'Library',
    does: 'Files in the library: screenshots, logo, product photos, uploads, AI pictures, voice, music and finished media.',
    cost: 'Free',
  },
];
