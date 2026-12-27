# Eye tracking: how it works and what was checked

`js/lib/gaze.js` treats each eye as a ball behind the eyelids, finds its center from the head's own axes, and reads the direction from the iris offset. Head turn is therefore already accounted for. People are placed in rough 3D (from the distance between the eyes) to decide whether one is looking at another.

Checked 2026-12-27 with Google's MediaPipe 0.10.18 Python face mesh, not the exact model file the browser downloads:

- 36 samples of people looking into a camera (33 frames from 11 GRID talkers, plus 3 photos, including a head turned about 20 degrees). Before the stretch below, the error was under 6 degrees on 32 and 11 degrees at worst, during a blink. The eye constants were tuned on these same samples, so expect somewhat worse on new faces.
- Sideways glances made by editing the irises in 12 faces: the direction was right every time, but the model's iris points moved only about 40% as far as the edit. Natural turned heads did not show that. `STRETCH = 1.4` is a middle value, not a measured one.

Not checked: real sideways glances with known angles, vertical accuracy, and speed on a phone.
