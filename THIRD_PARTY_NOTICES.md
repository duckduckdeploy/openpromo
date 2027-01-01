# Third-party notices

OpenPromo's own code is under the [MIT licence](LICENSE). The parts below come from others and keep
their own licences. Most other npm packages use permissive licences (MIT, ISC, BSD, Apache-2.0); run
`pnpm licenses list` for the full list.

| Part | Used for | Licence |
|---|---|---|
| [GSAP](https://gsap.com) | Animation in rendered videos | [GSAP Standard "no charge" licence](https://gsap.com/standard-license). **Not an open-source licence**: it does not allow use in some no-code animation tools that compete with Webflow. Read it before building a product on OpenPromo. |
| [FFmpeg](https://ffmpeg.org), through `ffmpeg-static` and, in Docker, Debian's package | Making video and audio | GPL-3.0-or-later for `ffmpeg-static`. It runs as a separate program. If you publish an image that contains it, you must follow the GPL for that program. |
| [Hyperframes](https://github.com/heygen-com/hyperframes) | Rendering HTML to video | Apache-2.0 |
| [sharp](https://sharp.pixelplumbing.com) and libvips | Pictures | Apache-2.0 and LGPL-3.0-or-later |
| [Lightning CSS](https://lightningcss.dev) | Building the site and dashboard | MPL-2.0 |
| [caniuse-lite](https://github.com/browserslist/caniuse-lite) | Browser data for builds | CC-BY-4.0 |
| [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (`apps/web/public/fonts`) | Site pictures | [SIL Open Font License 1.1](apps/web/public/fonts/OFL-Bricolage-Grotesque.txt) |
| [IBM Plex Sans](https://github.com/IBM/plex) (`apps/web/public/fonts`) | Site pictures | [SIL Open Font License 1.1](apps/web/public/fonts/OFL-IBM-Plex.txt) |
