// Lazy ELK layout helper. Imported dynamically by the topology viewer only
// when a graph is large enough that the plain in-thread arrangement is not
// suitable, so neither this module nor the worker chunk lands in the initial
// render path.
export interface ElkLayoutInput {
  /** Ids of the nodes to arrange. */
  ids: ReadonlyArray<string>;
  /** Undirected pairs that drive the layered algorithm. */
  pairs: ReadonlyArray<[string, string]>;
}

export interface ElkLayoutResult { positions: Map<string, { x: number; y: number }> }

const LAYOUT_TIMEOUT_MS = 60_000;

export function elkLayout(input: ElkLayoutInput): Promise<ElkLayoutResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(new URL("./elk.worker.js", import.meta.url), { type: "module" });
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      action();
    };
    const timer = setTimeout(() => { finish(() => reject(new Error("Layout timed out"))); }, LAYOUT_TIMEOUT_MS);
    worker.addEventListener("message", event => {
      const data = (event as MessageEvent<{ id?: number; layout?: { children?: Array<{ id: string; x: number; y: number }> }; error?: string }>).data;
      if (data.error) { finish(() => reject(new Error(data.error))); return; }
      const positions = new Map<string, { x: number; y: number }>();
      for (const child of data.layout?.children ?? []) {
        if (typeof child.id === "string" && Number.isFinite(child.x) && Number.isFinite(child.y)) positions.set(child.id, { x: child.x, y: child.y });
      }
      finish(() => resolve({ positions }));
    });
    worker.addEventListener("error", event => { void event; finish(() => reject(new Error("Layout worker failed"))); });
    // Only one request is ever sent per worker instance.
    worker.postMessage({
      id: 1,
      graph: {
        id: "root",
        layoutOptions: {
          algorithm: "layered",
          "elk.direction": "DOWN",
          "elk.spacing.nodeNode": "80",
          "elk.layered.spacing.nodeNodeBetweenLayers": "140",
          "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        },
        children: input.ids.map(id => ({ id, width: 260, height: 60 })),
        edges: input.pairs.map(([source, target], index) => ({ id: `e${index}`, source, target })),
      },
    });
  });
}
