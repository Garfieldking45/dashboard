// Helpers for the object detector's results.

// The 80 things the detector knows (COCO labels).
export const COCO = ["person","bicycle","car","motorcycle","airplane","bus","train","truck","boat","traffic light",
  "fire hydrant","stop sign","parking meter","bench","bird","cat","dog","horse","sheep","cow","elephant","bear",
  "zebra","giraffe","backpack","umbrella","handbag","tie","suitcase","frisbee","skis","snowboard","sports ball",
  "kite","baseball bat","baseball glove","skateboard","surfboard","tennis racket","bottle","wine glass","cup",
  "fork","knife","spoon","bowl","banana","apple","sandwich","orange","broccoli","carrot","hot dog","pizza",
  "donut","cake","chair","couch","potted plant","bed","dining table","toilet","tv","laptop","mouse","remote",
  "keyboard","cell phone","microwave","oven","toaster","sink","refrigerator","book","clock","vase","scissors",
  "teddy bear","hair drier","toothbrush"];

const NICE = { "cell phone":"phone", "tv":"TV", "sports ball":"ball", "dining table":"table", "potted plant":"plant", "hair drier":"hair dryer" };
export const nice = n => NICE[n] || n;
export const Nice = n => { const s = nice(n); return s.charAt(0).toUpperCase() + s.slice(1); };

// Flatten a detector result into plain boxes: {x, y, w, h, cls, score} in video pixels.
export function parseDets(res, keep){
  const out = [];
  for (const d of res?.detections || []){
    const c = d.categories?.[0], b = d.boundingBox;
    if (!c || !b || (keep && !keep(c.categoryName))) continue;
    out.push({ x:b.originX, y:b.originY, w:b.width, h:b.height, cls:c.categoryName, score:c.score });
  }
  return out;
}

// Speed units shared by the newer modes (starts from whatever SpeedScope used).
export function unitStore(app){
  const KEY = "tracklab.units";
  return {
    get(){ const u = app.store.get(KEY, null) ?? app.store.get("speedscope.units", "mph"); return u === "kmh" ? "kmh" : "mph"; },
    set(u){ app.store.set(KEY, u); },
  };
}
