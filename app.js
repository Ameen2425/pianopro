/* =============================================
   VIRTUAL PIANO STUDIO — MAIN SCRIPT
   ============================================= */

/* ---------- AUDIO CONTEXT ---------- */
const AudioCtx = window.AudioContext || window.webkitAudioContext;
let ctx = null;

function getCtx() {
  if (!ctx) ctx = new AudioCtx();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/* ---------- STATE ---------- */
let octave        = 4;
let volume        = 0.8;
let sustainMode   = false;
let showLabels    = true;
let isRecording   = false;
let isPlaying     = false;
let recordedNotes = [];
let recordStart   = null;
let playbackTimer = null;
let activeOscillators = {};   // noteId → {osc, gain}
let sustainedNotes    = {};   // noteId → {osc, gain}

/* ---------- NOTE DEFINITIONS ---------- */
// Each "note" = { id, name, isBlack, offsetLeft (% within octave group) }
const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

// White keys per octave in order
const WHITE_NOTES = ['C','D','E','F','G','A','B'];

// Full key layout for ONE octave (white widths + black offsets)
// We'll render 2 octaves (14 white keys)
const OCTAVES_TO_SHOW = 2;
const NOTES_PER_OCTAVE = 12;

// Keyboard mapping  key → semitone relative to octave root C
const KEY_MAP = {
  'a': 0,   // C
  'w': 1,   // C#
  's': 2,   // D
  'e': 3,   // D#
  'd': 4,   // E
  'f': 5,   // F
  't': 6,   // F#
  'g': 7,   // G
  'y': 8,   // G#
  'h': 9,   // A
  'u': 10,  // A#
  'j': 11,  // B
  'k': 12,  // C (next octave)
};

const KEY_DISPLAY = {
  0:'A', 1:'W', 2:'S', 3:'E', 4:'D', 5:'F', 6:'T', 7:'G', 8:'Y', 9:'H', 10:'U', 11:'J', 12:'K'
};

/* ---------- BUILD KEYBOARD ---------- */
const pianoEl = document.getElementById('piano-keyboard');

function buildKeyboard() {
  pianoEl.innerHTML = '';

  const whiteKeyW = getWhiteKeyWidth();
  let whiteIndex = 0;

  for (let oct = 0; oct < OCTAVES_TO_SHOW; oct++) {
    const actualOctave = octave + oct;

    // We use a wrapper div per octave for positional math
    const octWrapper = document.createElement('div');
    octWrapper.style.cssText = `position:relative; display:flex; flex-shrink:0;`;

    // Black key positions within one octave (as fractions of white-key widths)
    // C# after C(0), D# after D(1), F# after F(3), G# after G(4), A# after A(5)
    const blackOffsets = {1:0.6, 3:1.6, 6:3.6, 8:4.6, 10:5.6}; // semitone → white-key offset

    // Build white keys
    for (let w = 0; w < 7; w++) {
      const noteName = WHITE_NOTES[w];
      const semitone = NOTE_NAMES.indexOf(noteName);
      const noteId = `${noteName}${actualOctave}`;
      const globalSemitone = oct * 12 + semitone;
      const keyLabel = KEY_DISPLAY[globalSemitone] ?? '';

      const el = document.createElement('div');
      el.className = 'key-white';
      el.dataset.note = noteId;
      el.dataset.freq = noteToFreq(noteName, actualOctave);
      el.dataset.name = noteName;

      if (showLabels) {
        el.innerHTML = `<span class="key-note">${noteName}${actualOctave}</span><span class="key-label">${keyLabel}</span>`;
      } else {
        el.innerHTML = `<span class="key-note">${noteName}${actualOctave}</span>`;
      }

      el.addEventListener('mousedown', e => { e.preventDefault(); playNote(el); });
      el.addEventListener('mouseup',   e => stopNote(el));
      el.addEventListener('mouseleave',e => stopNote(el));
      el.addEventListener('touchstart', e => { e.preventDefault(); playNote(el); }, {passive:false});
      el.addEventListener('touchend',   e => stopNote(el));

      octWrapper.appendChild(el);
      whiteIndex++;
    }

    // Build black keys (absolutely positioned over white keys)
    for (const [semStr, offset] of Object.entries(blackOffsets)) {
      const semitone = parseInt(semStr);
      const noteName = NOTE_NAMES[semitone];
      const noteId = `${noteName}${actualOctave}`;
      const globalSemitone = oct * 12 + semitone;
      const keyLabel = KEY_DISPLAY[globalSemitone] ?? '';

      const el = document.createElement('div');
      el.className = 'key-black';
      el.dataset.note = noteId;
      el.dataset.freq = noteToFreq(noteName, actualOctave);
      el.dataset.name = noteName;

      if (showLabels) {
        el.innerHTML = `<span class="key-label">${keyLabel}</span>`;
      }

      // Position = offset * white-key-width, centered
      el.style.left = `calc(${offset} * ${whiteKeyW}px - ${getBlackKeyWidth()/2}px)`;

      el.addEventListener('mousedown', e => { e.preventDefault(); playNote(el); });
      el.addEventListener('mouseup',   e => stopNote(el));
      el.addEventListener('mouseleave',e => stopNote(el));
      el.addEventListener('touchstart', e => { e.preventDefault(); playNote(el); }, {passive:false});
      el.addEventListener('touchend',   e => stopNote(el));

      octWrapper.appendChild(el);
    }

    pianoEl.appendChild(octWrapper);
  }
}

function getWhiteKeyWidth() {
  // Read from CSS computed or fallback
  const key = pianoEl.querySelector('.key-white');
  if (key) return key.getBoundingClientRect().width || 50;
  return 50;
}
function getBlackKeyWidth() {
  const key = pianoEl.querySelector('.key-black');
  if (key) return key.getBoundingClientRect().width || 30;
  return 30;
}

/* ---------- FREQUENCY MATH ---------- */
function noteToFreq(note, oct) {
  const semis = NOTE_NAMES.indexOf(note);
  // A4 = 440Hz, MIDI note 69
  const midi = (oct + 1) * 12 + semis;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/* ---------- AUDIO SYNTHESIS (real piano-like tone) ---------- */
function playNote(el) {
  const noteId = el.dataset.note;
  if (activeOscillators[noteId]) return;

  getCtx();

  const freq  = parseFloat(el.dataset.freq);

  // Master gain
  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0, ctx.currentTime);
  masterGain.gain.linearRampToValueAtTime(volume * 0.6, ctx.currentTime + 0.008);
  masterGain.connect(ctx.destination);

  // Oscillators for rich piano tone
  const partials = [
    {type:'triangle', ratio:1,    gainMul:0.6},
    {type:'sine',     ratio:2,    gainMul:0.15},
    {type:'sine',     ratio:3,    gainMul:0.08},
    {type:'sine',     ratio:4,    gainMul:0.04},
    {type:'sine',     ratio:0.5,  gainMul:0.1},
  ];

  const oscs = partials.map(p => {
    const osc = ctx.createOscillator();
    const g   = ctx.createGain();
    osc.type = p.type;
    osc.frequency.value = freq * p.ratio;
    g.gain.value = p.gainMul;
    osc.connect(g);
    g.connect(masterGain);
    osc.start();
    return {osc, g};
  });

  // Natural decay envelope (piano-like)
  masterGain.gain.setValueAtTime(volume * 0.6, ctx.currentTime + 0.008);
  masterGain.gain.exponentialRampToValueAtTime(volume * 0.35, ctx.currentTime + 0.3);
  masterGain.gain.exponentialRampToValueAtTime(volume * 0.15, ctx.currentTime + 1.2);
  masterGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 4);

  activeOscillators[noteId] = { oscs, masterGain };

  // Visual feedback
  el.classList.add('active');

  // Note display
  document.getElementById('note-display').textContent = el.dataset.note;

  // Emit particles on press
  emitNoteParticles(el);

  // Recording
  if (isRecording) {
    recordedNotes.push({
      noteId,
      freq,
      time: (performance.now() - recordStart),
      el: noteId
    });
    document.getElementById('rec-count').textContent = `${recordedNotes.length} notes`;
  }
}

function stopNote(el) {
  const noteId = el.dataset.note;
  const entry  = activeOscillators[noteId];
  if (!entry) return;

  el.classList.remove('active');

  if (sustainMode) {
    sustainedNotes[noteId] = entry;
    delete activeOscillators[noteId];
    return;
  }

  releaseNote(noteId, entry);
  delete activeOscillators[noteId];
}

function releaseNote(noteId, entry) {
  const { masterGain, oscs } = entry;
  const now = ctx.currentTime;
  masterGain.gain.cancelScheduledValues(now);
  masterGain.gain.setValueAtTime(masterGain.gain.value, now);
  masterGain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
  oscs.forEach(({osc}) => {
    try { osc.stop(now + 0.45); } catch(e) {}
  });
}

function releaseSustained() {
  for (const [id, entry] of Object.entries(sustainedNotes)) {
    releaseNote(id, entry);
    const el = pianoEl.querySelector(`[data-note="${id}"]`);
    if (el) el.classList.remove('active');
  }
  sustainedNotes = {};
}

/* ---------- KEYBOARD EVENTS ---------- */
const pressedKeys = new Set();

document.addEventListener('keydown', e => {
  if (e.repeat) return;
  const k = e.key.toLowerCase();
  if (pressedKeys.has(k)) return;
  pressedKeys.add(k);

  if (k in KEY_MAP) {
    const semi = KEY_MAP[k];
    const oct  = semi === 12 ? (parseInt(document.getElementById('oct-display').textContent) + 1)
                              : parseInt(document.getElementById('oct-display').textContent);
    const noteName = NOTE_NAMES[semi % 12];
    const noteId   = `${noteName}${oct}`;
    const el = pianoEl.querySelector(`[data-note="${noteId}"]`);
    if (el) playNote(el);
  }
});

document.addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  pressedKeys.delete(k);

  if (k in KEY_MAP) {
    const semi = KEY_MAP[k];
    const oct  = semi === 12 ? (parseInt(document.getElementById('oct-display').textContent) + 1)
                              : parseInt(document.getElementById('oct-display').textContent);
    const noteName = NOTE_NAMES[semi % 12];
    const noteId   = `${noteName}${oct}`;
    const el = pianoEl.querySelector(`[data-note="${noteId}"]`);
    if (el) stopNote(el);
  }
});

/* ---------- CONTROLS ---------- */
// Volume
document.getElementById('volume').addEventListener('input', e => {
  volume = e.target.value / 100;
  document.getElementById('vol-display').textContent = e.target.value;
});

// Octave
document.getElementById('oct-down').addEventListener('click', () => {
  if (octave > 1) { octave--; updateOctaveDisplay(); buildKeyboard(); }
});
document.getElementById('oct-up').addEventListener('click', () => {
  if (octave < 7) { octave++; updateOctaveDisplay(); buildKeyboard(); }
});
function updateOctaveDisplay() {
  document.getElementById('oct-display').textContent = octave;
}

// Sustain
document.getElementById('sustain-btn').addEventListener('click', () => {
  sustainMode = !sustainMode;
  const btn = document.getElementById('sustain-btn');
  btn.textContent = sustainMode ? 'Sustain On' : 'Sustain Off';
  btn.classList.toggle('active-btn', sustainMode);
  if (!sustainMode) releaseSustained();
});

// Labels
document.getElementById('labels-btn').addEventListener('click', () => {
  showLabels = !showLabels;
  const btn = document.getElementById('labels-btn');
  btn.textContent = showLabels ? 'Labels On' : 'Labels Off';
  btn.classList.toggle('active-btn', showLabels);
  buildKeyboard();
});

// Record
document.getElementById('record-btn').addEventListener('click', () => {
  isRecording = !isRecording;
  const btn = document.getElementById('record-btn');
  const dot = document.getElementById('rec-dot');
  if (isRecording) {
    recordedNotes = [];
    recordStart   = performance.now();
    btn.textContent = '■ Stop';
    btn.classList.add('recording');
    dot.classList.add('visible');
    document.getElementById('rec-count').textContent = '0 notes';
  } else {
    btn.textContent = '● Record';
    btn.classList.remove('recording');
    dot.classList.remove('visible');
    document.getElementById('rec-count').textContent = `${recordedNotes.length} recorded`;
  }
});

// Play
document.getElementById('play-btn').addEventListener('click', () => {
  if (isPlaying) return;
  if (!recordedNotes.length) return;
  isPlaying = true;
  const btn = document.getElementById('play-btn');
  btn.textContent = '⏸ Playing';
  btn.classList.add('playing');

  getCtx();

  recordedNotes.forEach(note => {
    const delay = note.time;
    setTimeout(() => {
      const el = pianoEl.querySelector(`[data-note="${note.el}"]`);
      if (el) {
        playNote(el);
        setTimeout(() => stopNote(el), 400);
      }
    }, delay);
  });

  const totalTime = recordedNotes[recordedNotes.length-1]?.time ?? 0;
  setTimeout(() => {
    isPlaying = false;
    btn.textContent = '▶ Play';
    btn.classList.remove('playing');
  }, totalTime + 600);
});

// Clear
document.getElementById('clear-btn').addEventListener('click', () => {
  recordedNotes = [];
  document.getElementById('rec-count').textContent = '';
});

/* ---------- PARTICLES SYSTEM ---------- */
const canvas  = document.getElementById('particles-canvas');
const pctx    = canvas.getContext('2d');
const particles = [];

function resizeCanvas() {
  canvas.width  = window.innerWidth;
  canvas.height = window.innerHeight;
}
resizeCanvas();
window.addEventListener('resize', () => { resizeCanvas(); buildKeyboard(); });

class Particle {
  constructor(x, y, fromNote) {
    this.x = x; this.y = y;
    this.size = Math.random() * 3 + 1;
    this.speedX = (Math.random() - 0.5) * 1.5;
    this.speedY = Math.random() * -2 - 1;
    this.alpha  = 1;
    this.fromNote = fromNote;
    this.color = fromNote
      ? `hsl(${Math.random() * 60 + 190}, 100%, 70%)`
      : `hsl(${Math.random() * 360}, 70%, 60%)`;
    this.life = fromNote ? 1.5 : 0.6;
  }
  update() {
    this.x += this.speedX;
    this.y += this.speedY;
    this.speedY += 0.03;
    this.alpha -= 0.005 / this.life;
    this.size  *= 0.995;
  }
  draw() {
    pctx.save();
    pctx.globalAlpha = Math.max(0, this.alpha);
    pctx.fillStyle = this.color;
    pctx.shadowBlur  = 6;
    pctx.shadowColor = this.color;
    pctx.beginPath();
    pctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
    pctx.fill();
    pctx.restore();
  }
}

// Ambient background particles
function spawnAmbient() {
  if (particles.length < 60) {
    particles.push(new Particle(
      Math.random() * canvas.width,
      canvas.height + 10,
      false
    ));
  }
}

function emitNoteParticles(el) {
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width/2;
  const cy = rect.top;
  for (let i = 0; i < 12; i++) {
    particles.push(new Particle(cx, cy, true));
  }
}

function animateParticles() {
  pctx.clearRect(0, 0, canvas.width, canvas.height);

  // Draw gradient bg
  const grad = pctx.createRadialGradient(canvas.width/2, canvas.height/2, 0,
                                          canvas.width/2, canvas.height/2, canvas.height);
  grad.addColorStop(0, 'rgba(20,5,40,0.85)');
  grad.addColorStop(0.5,'rgba(10,5,30,0.9)');
  grad.addColorStop(1, 'rgba(5,0,15,0.95)');
  pctx.fillStyle = grad;
  pctx.fillRect(0, 0, canvas.width, canvas.height);

  spawnAmbient();

  for (let i = particles.length - 1; i >= 0; i--) {
    particles[i].update();
    particles[i].draw();
    if (particles[i].alpha <= 0 || particles[i].y < -20) {
      particles.splice(i, 1);
    }
  }

  requestAnimationFrame(animateParticles);
}

/* ---------- INIT ---------- */
window.addEventListener('load', () => {
  animateParticles();
  buildKeyboard();

  // Dismiss loader after animation
  setTimeout(() => {
    document.getElementById('loader').classList.add('hidden');
    document.getElementById('app').classList.add('visible');
  }, 2000);
});