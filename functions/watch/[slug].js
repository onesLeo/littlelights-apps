// /watch/<slug>: prerendered videos are plain files; a video published after the last build is looked
// up here (see lib/edge.mjs). Unknown slugs stay a 404.
import { postPage } from '../../lib/edge.mjs';
// GET and HEAD alike: a link checker's HEAD for a page that is live but not built yet must get the same 200.
export const onRequestGet = (context) => postPage(context, 'reel');
export const onRequestHead = onRequestGet;
