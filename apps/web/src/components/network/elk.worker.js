// Web worker for ELK layered layout. Kept out of the initial render path:
// this file is only fetched when the topology viewer auto-lays out a graph
// that is too large for the simple in-thread layered arrangement.
import ELK from "elkjs/lib/elk.bundled.js";

const elk = new ELK();
addEventListener("message", async event => {
  const { id, graph } = event.data ?? {};
  try {
    const layout = await elk.layout(graph);
    postMessage({ id, layout });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
});
