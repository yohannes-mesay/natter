/**
 * Android's Share sheet posts here. The service worker normally answers first (and keeps the shared words
 * on the device); if it ever isn't running, just open the app rather than showing an error.
 */
const toHome = () => new Response(null, { status: 303, headers: { Location: "/", "Cache-Control": "no-store" } });

export const POST = toHome;
export const GET = toHome;
