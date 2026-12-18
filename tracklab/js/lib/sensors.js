// Phone motion sensor access. iPhones only share motion data after you tap to allow it, and many
// laptops have no motion sensor at all, so both cases get a clear answer instead of silence.

// Must be called from a tap. Resolves "ok", "denied" or "unsupported".
export async function motionAccess(){
  if (typeof DeviceMotionEvent === "undefined") return "unsupported";
  if (typeof DeviceMotionEvent.requestPermission === "function"){
    try{ return (await DeviceMotionEvent.requestPermission()) === "granted" ? "ok" : "denied"; }
    catch{ return "denied"; }
  }
  return "ok";
}

// Calls onSample({ mag, ax, ay, az, lin, t }) for each reading (mag = total acceleration including
// gravity, m/s²; lin = acceleration without gravity when the phone provides it, else null).
// Calls onSilent() if nothing arrives within 2 seconds. Returns a function that stops listening.
export function listenMotion(onSample, onSilent){
  let got = false;
  const h = e => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null) return;
    got = true;
    const a = e.acceleration;
    onSample({ mag:Math.hypot(g.x, g.y, g.z), ax:g.x, ay:g.y, az:g.z,
      lin:a && a.x != null ? { x:a.x, y:a.y, z:a.z } : null, t:performance.now() });
  };
  addEventListener("devicemotion", h);
  const timer = setTimeout(() => { if (!got) onSilent?.(); }, 2000);
  return () => { removeEventListener("devicemotion", h); clearTimeout(timer); };
}

export const motionMessage = r => r === "denied"
  ? "Motion access was turned down. On iPhone, close and reopen this page, then tap Start and choose Allow."
  : "This device isn't sharing motion data. Open this page on your phone.";
