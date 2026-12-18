// Event detectors used by several modes: line crossings, ball bounces, hoop shots, jumps, steps,
// claps and exercise reps. Pure functions of their inputs, so they can be tested on their own.
import { median } from "./stats.js";

/* ---------- line crossings (people and car counter) ---------- */
// Signed distance in px from point p to the line through a and b (sign tells the side).
export function sideOf(line, p){
  const dx = line.b.x - line.a.x, dy = line.b.y - line.a.y, L = Math.hypot(dx, dy) || 1;
  return (dx * (p.y - line.a.y) - dy * (p.x - line.a.x)) / L;
}
// Where along the segment p projects: 0 at a, 1 at b.
const along = (line, p) => {
  const dx = line.b.x - line.a.x, dy = line.b.y - line.a.y, L2 = dx * dx + dy * dy || 1;
  return ((p.x - line.a.x) * dx + (p.y - line.a.y) * dy) / L2;
};
// Counts an object once each time it goes fully from one side to the other. A dead band (margin px
// either side of the line) plus needing 3 frames in a row on the new side stops a jittery box
// standing on the line from counting over and over.
export function createLineCounter(){
  const st = new Map();
  return {
    update(id, p, line, margin){
      const s = sideOf(line, p), t = along(line, p);
      const o = st.get(id) ?? { side:0, cand:0, n:0 };
      st.set(id, o);
      if (Math.abs(s) < margin || t < -0.1 || t > 1.1){ o.n = 0; return 0; }
      const now = Math.sign(s);
      if (now === o.side){ o.n = 0; return 0; }
      o.n = o.cand === now ? o.n + 1 : 1; o.cand = now;
      if (o.n < 3) return 0;
      const crossed = o.side !== 0;
      o.side = now; o.n = 0;
      return crossed ? now : 0;
    },
    forget(id){ st.delete(id); },
    clear(){ st.clear(); },
  };
}

/* ---------- ball bounces (juggling) ---------- */
// Counts each time a ball stops falling and starts rising by at least `prom` px: one touch.
export function createBounceCounter(){
  let dir = 0, ext = null, lo = null, hi = null;
  return {
    feed(y, prom){
      if (ext === null){ ext = lo = hi = y; return false; }
      if (dir === 0){
        lo = Math.min(lo, y); hi = Math.max(hi, y);
        if (y - lo > prom){ dir = 1; ext = y; } else if (hi - y > prom){ dir = -1; ext = y; }
        return false;
      }
      if (dir === 1){                         // falling (y grows downward)
        if (y > ext) ext = y;
        else if (ext - y > prom){ dir = -1; ext = y; return true; }
      } else {                                // rising
        if (y < ext) ext = y;
        else if (y - ext > prom){ dir = 1; ext = y; }
      }
      return false;
    },
    reset(){ dir = 0; ext = lo = hi = null; },
  };
}

/* ---------- hoop shots ---------- */
// A shot attempt is a ball that was above the rim and then drops past rim height. It's a make
// if it drops past rim height inside the rim. Returns "make", "miss" or null for each new point.
export function shotEvent(prev, p, hoop, aboveAt, now){
  if (!prev || !(prev.y < hoop.y && p.y >= hoop.y) || !aboveAt || now - aboveAt > 2500) return null;
  const f = (hoop.y - prev.y) / ((p.y - prev.y) || 1), xAt = prev.x + f * (p.x - prev.x);
  return Math.abs(xAt - hoop.x) <= hoop.w / 2 ? "make" : "miss";
}

/* ---------- jumps (phone motion sensor) ---------- */
// While you're in the air the phone is in free fall and reads near 0 g. The time from takeoff to
// landing gives the jump height: h = g * t^2 / 8.
// `rest` is what this phone reads standing still (sensors are often a few percent off 9.81).
export function createJumpDetector(g = 9.81, rest = g){
  const FREE = 0.45 * rest;
  let state = "ground", start = 0, prev = null, sum = 0, n = 0;
  return {
    feed(mag, t){
      let ev = null;
      if (prev){
        if (state === "ground" && prev.m >= FREE && mag < FREE){
          state = "air"; start = prev.t + (t - prev.t) * (prev.m - FREE) / (prev.m - mag); sum = 0; n = 0;
        } else if (state === "air"){
          if (mag < FREE){ sum += mag; n++; if (t - start > 1500) state = "ground"; }
          else {
            const land = prev.t + (t - prev.t) * (FREE - prev.m) / (mag - prev.m), flight = (land - start) / 1000;
            state = "ground";
            if (flight >= 0.12 && flight <= 1.2 && n >= 3 && sum / n < 0.3 * rest) ev = { flight, height: g * flight * flight / 8 };
          }
        }
      }
      prev = { m:mag, t };
      return ev;
    },
    get inAir(){ return state === "air"; },
  };
}

/* ---------- steps (phone motion sensor) ---------- */
// Each step makes a bump in acceleration. Gravity and slow posture changes are removed, then a step
// is a peak above an adaptive threshold at least 250 ms after the previous one.
export function createStepCounter(){
  let slow = null, fast = 0, varc = 1, last = null, prev1 = 0, prev2 = 0, lastStep = 0, steps = 0;
  const gaps = [];
  return {
    feed(mag, t){
      if (slow === null){ slow = mag; last = t; return false; }
      const dt = Math.max(0.001, (t - last) / 1000); last = t;
      slow += (mag - slow) * Math.min(1, dt / 1.0);
      fast += (mag - slow - fast) * Math.min(1, dt / 0.08);
      varc += (fast * fast - varc) * Math.min(1, dt / 2.5);
      const thr = Math.max(0.6, 0.9 * Math.sqrt(varc));
      let step = false;
      if (prev1 > thr && prev1 >= prev2 && prev1 > fast && t - lastStep > 250){
        if (lastStep && t - lastStep < 2000){ gaps.push(t - lastStep); if (gaps.length > 10) gaps.shift(); }
        lastStep = t; steps++; step = true;
      }
      prev2 = prev1; prev1 = fast;
      return step;
    },
    get steps(){ return steps; },
    // Steps per minute, from the last few step gaps; 0 once you've stopped.
    cadence(now){ return gaps.length >= 3 && now - lastStep < 2500 ? 60000 / median(gaps) : 0; },
    reset(){ steps = 0; gaps.length = 0; lastStep = 0; },
  };
}

/* ---------- claps (microphone) ---------- */
// A clap is a sudden burst far above the room's background that dies away within ~160 ms.
// Speech and music stay loud for longer, so they don't count.
export function createClapDetector(){
  let bg = 0.003, cand = null, lastClap = 0, prevRms = 0;
  return {
    feed(rms, peak, t){
      let clap = false;
      const quietBefore = prevRms < bg * 3;
      prevRms = rms;
      if (cand){
        if (rms > cand.peak) cand.peak = rms;
        if (rms < cand.peak * 0.35){
          if (t - cand.t <= 160 && t - lastClap > 120){ clap = true; lastClap = t; }
          cand = null;
        } else if (t - cand.t > 160) cand = null;
      } else if (quietBefore && rms > bg * 8 && rms > 0.02 && peak > 0.12) cand = { t, peak:rms };
      else bg += (rms - bg) * 0.02;
      return clap;
    },
    get background(){ return bg; },
  };
}

/* ---------- reps (exercise) ---------- */
// One rep = joint angle goes below `down` and back above `up`. Starts once you're in the up position.
export function createRepCounter({ down, up }){
  let phase = "ready", reps = 0, minA = 180, t0 = 0;
  return {
    feed(a, t){
      if (phase === "ready"){ if (a > up) phase = "up"; return null; }
      if (phase === "up" && a < down){ phase = "down"; minA = a; t0 = t; return null; }
      if (phase === "down"){
        minA = Math.min(minA, a);
        if (a > up){ phase = "up"; reps++; return { reps, min:minA, secs:(t - t0) / 1000 }; }
      }
      return null;
    },
    get reps(){ return reps; }, get phase(){ return phase; },
    reset(){ reps = 0; phase = "ready"; },
  };
}
