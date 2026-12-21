// Optional: serves peach.construction/innovator/* from GitHub Pages.
// Only needed if peach.construction's DNS is on Cloudflare. Add this as a Worker with the route
//   peach.construction/innovator*
// Everything else on peach.construction is left alone.
const ORIGIN = "https://soulfire1.github.io/energy-tracker";
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/innovator") return Response.redirect(url.origin + "/innovator/" + url.search, 301);
    const res = await fetch(ORIGIN + url.pathname + url.search, { headers: { "User-Agent": request.headers.get("User-Agent") || "" }, redirect: "follow" });
    const out = new Response(res.body, res);
    out.headers.delete("x-github-request-id");
    return out;
  },
};
