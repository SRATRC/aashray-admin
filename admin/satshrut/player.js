// ════════════════════════════════════════════════════════════════════════════
//  Satshrut Session Player (Single Unified Player Engine)
//  Sequence: Phase 1 (Video) → Phase 2 (Audio) → Phase 3 (Video) → Phase 4 (Audio)
// ════════════════════════════════════════════════════════════════════════════

let sessionData = null;      // Loaded from API
let player = null;           // Single unified YT.Player instance
let playerReady = false;
let sessionStarted = false;
let isBhaktiMode = false;    // Monday Bhakti: single-phase video-only session
let is17thMorningMode = false; // 17th Monthly Morning Sadhana: 7-phase session
let seventeenthSteps = [];   // Active steps for 17th morning
let currentStepPlayCount = 1;// For repeating clips (1 or 2)

// Timing
let currentPhase = -1;       // 0–3
let phaseDurations = [];     // Configured durations [video, audio, video, audio] in seconds
let timerInterval = null;
let totalSessionDuration = 0;

// Pause tracking
let isPaused = false;
let phaseLoading = false; // Prevents ENDED events from triggering nextPhase while loadVideoById is changing videos
let currentSubPhase = 0;  // 0 for Video 1 segment, 1 for Video 2 segment

// Phase definitions
const PHASES = [
  { label: 'Phase 1 — Video Playing', type: 'video', desc: 'Remaining in this phase' },
  { label: 'Phase 2 — Meditation Audio', type: 'audio', desc: 'Remaining in this phase' },
  { label: 'Phase 3 — Video Playing', type: 'video', desc: 'Remaining in this phase' },
  { label: 'Phase 4 — Meditation Audio', type: 'audio', desc: 'Remaining in this phase' }
];

// ── Utilities ────────────────────────────────────────────────────────────────

function formatHMS(secs) {
  secs = Math.max(0, Math.round(secs));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatMinSec(secs) {
  secs = Math.max(0, Math.round(secs));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${sessionStorage.getItem('token')}`
  };
}

// ── Load session from API ─────────────────────────────────────────────────────

async function loadSession() {
  const params = new URLSearchParams(window.location.search);
  const dateParam = params.get('date');
  const slotParam = params.get('slot');

  let url = `${CONFIG.basePath}/satshrut/today`;
  const query = [];
  if (dateParam) query.push(`date=${dateParam}`);
  if (slotParam) query.push(`slot=${slotParam}`);
  if (query.length > 0) url += `?${query.join('&')}`;

  try {
    const res = await fetch(url, { headers: authHeaders() });
    const json = await res.json();

    if (!res.ok) {
      showNoSession(`Error loading session: ${json.message}`);
      return;
    }

    if (!json.data) {
      showNoSession(json.message || 'No session scheduled for today.');
      return;
    }

    sessionData = json.data;

    // ── 17th Monthly Morning mode (7-step sequence) ────────────────────────────
    if (sessionData.session_type === '17th_morning') {
      is17thMorningMode = true;
      seventeenthSteps = (sessionData.steps || []).filter(st => st.youtube_id);
      if (seventeenthSteps.length === 0) {
        showNoSession('No videos configured for this month\'s 17th Morning session.');
        return;
      }
      populate17thMorningInfo();
      loadYouTubeAPI();
      return;
    }

    // ── Bhakti mode: single-phase video-only session (Monday) ──────────────────
    if (sessionData.session_type === 'bhakti') {
      isBhaktiMode = true;
      populateBhaktiInfo();
      loadYouTubeAPI();
      return;
    }
    // ────────────────────────────────────────────────────────────────────────

    if (!sessionData.audio1_youtube_id && !sessionData.audio2_youtube_id) {
      showNoSession('No meditation audio configured. Please set the default audio in Audio Configuration.');
      return;
    }

    populateSessionInfo();
    loadYouTubeAPI();

  } catch (err) {
    console.error('Failed to load session:', err);
    showNoSession('Network error loading session. Please check your connection.');
  }
}

// ── UI helpers ────────────────────────────────────────────────────────────────

function showNoSession(msg) {
  document.getElementById('no-session-panel').style.display = 'block';
  document.getElementById('noSessionMsg').textContent = msg;
  document.getElementById('player-panel').style.display = 'none';
}

function updateTitleForSegment() {
  const s = sessionData;
  if (is17thMorningMode) {
    document.getElementById('pageTitle').textContent =
      `Satshrut — 17th Morning Sadhana (${formatDate(s.session_date, s.session_date)})`;
    return;
  }
  if (isBhaktiMode) {
    const weekText = s.notes || (s.week_index !== undefined ? `Week ${s.week_index + 1}` : 'Week 1');
    document.getElementById('pageTitle').textContent =
      `Satshrut — Monday Bhakti (${weekText})`;
    return;
  }
  let activeNotes = s.notes;
  if (currentSubPhase === 1 && s.notes2) {
    activeNotes = s.notes2;
  }
  document.getElementById('pageTitle').textContent =
    `Satshrut — ${formatDate(s.session_date, s.session_date)}${activeNotes ? ` (${activeNotes})` : ''}`;
}

// ── 17th Morning info population (6-phase sequence) ───────────────────────────

let seventeenthStepDurations = {};

function populate17thMorningInfo() {
  const s = sessionData;
  updateTitleForSegment();

  document.getElementById('chipDate').textContent = formatDate(s.session_date, s.session_date);
  const durLabel = document.getElementById('chipVideoDurLabel');
  if (durLabel) durLabel.textContent = 'Total Duration';
  document.getElementById('chipVideoDur').textContent = '...';

  const audioChipEl = document.getElementById('chipAudioDur')?.closest('.info-chip');
  const totalChipEl = document.getElementById('chipTotal')?.closest('.info-chip');
  if (audioChipEl) audioChipEl.style.display = 'none';
  if (totalChipEl) totalChipEl.style.display = 'none';

  // Render dynamic 6-phase timeline
  const timeline = document.getElementById('phaseTimeline');
  if (timeline) {
    timeline.innerHTML = '';
    seventeenthSteps.forEach((step, idx) => {
      if (idx > 0) {
        const arrow = document.createElement('div');
        arrow.className = 'phase-arrow';
        arrow.textContent = '›';
        timeline.appendChild(arrow);
      }
      const block = document.createElement('div');
      block.className = 'phase-block';
      block.id = `phase-17th-${idx}`;
      block.onclick = () => jumpToPhase(idx);
      block.title = `Step ${idx + 1}: ${step.label}`;
      block.innerHTML = `
        <div class="ph-label">Step ${idx + 1}</div>
        <div class="ph-type">${step.label}</div>
        <div class="ph-dur" id="ph-17th-dur-${idx}"></div>
      `;
      timeline.appendChild(block);
    });
  }

  document.getElementById('player-panel').style.display = 'block';
}

function fetch17thStepDurations() {
  if (!is17thMorningMode || !seventeenthSteps.length) return;

  const container = document.getElementById('yt-17th-previews') || document.body;

  seventeenthSteps.forEach((step, idx) => {
    if (!step.youtube_id) return;
    const divId = `yt-17th-preview-${idx}`;
    let el = document.getElementById(divId);
    if (!el) {
      el = document.createElement('div');
      el.id = divId;
      el.style.cssText = 'position:fixed;bottom:-500px;left:-500px;width:1px;height:1px;overflow:hidden;pointer-events:none;visibility:hidden;';
      container.appendChild(el);
    }

    const p = new YT.Player(divId, {
      height: '1',
      width: '1',
      videoId: step.youtube_id,
      events: {
        onReady: () => {
          let attempts = 0;
          const poll = setInterval(() => {
            attempts++;
            if (typeof p.getDuration === 'function' && p.getDuration() > 0) {
              const dur = p.getDuration();
              seventeenthStepDurations[idx] = dur;
              clearInterval(poll);
              update17thTotalDuration();
            } else if (attempts > 25) {
              clearInterval(poll);
            }
          }, 300);
        }
      }
    });
  });
}

function update17thTotalDuration() {
  let totalSecs = 0;

  seventeenthSteps.forEach((step, idx) => {
    const dur = seventeenthStepDurations[idx] || 0;
    const durEl = document.getElementById(`ph-17th-dur-${idx}`);
    if (durEl && dur > 0) {
      durEl.textContent = `${formatMinSec(dur)}${step.repeat > 1 ? ` (${step.repeat}x)` : ''}`;
    }
    totalSecs += dur * (step.repeat || 1);
  });

  if (totalSecs > 0) {
    totalSessionDuration = totalSecs;
    const m = Math.floor(totalSecs / 60);
    const s = Math.round(totalSecs % 60);
    const durStr = m > 0 ? `${m}m ${s > 0 ? `${s}s` : ''}` : `${s}s`;
    document.getElementById('chipVideoDur').textContent = `${formatHMS(totalSecs)} (${durStr.trim()})`;
  }
}

// ── Bhakti info population (single-phase, video only) ──────────────────────────

function populateBhaktiInfo() {
  const s = sessionData;
  const vidDur = s.video_duration_seconds || 0;
  const speed = Number(s.playback_speed || 1.0);
  const effDur = Math.round(vidDur / (speed || 1.0));

  updateTitleForSegment();
  document.getElementById('chipDate').textContent = formatDate(s.session_date, s.session_date);

  let timingText = '';
  if (s.video_end_seconds && s.video_end_seconds > (s.video_start_seconds || 0)) {
    timingText = `${formatHMS(s.video_start_seconds || 0)} – ${formatHMS(s.video_end_seconds)}`;
  } else {
    timingText = 'Full video';
  }
  if (speed !== 1.0) {
    timingText += ` (${speed}x)`;
  }
  document.getElementById('chipVideoDur').textContent = timingText;

  // Hide audio + total chips — not relevant for single-video bhakti
  const audioChipEl = document.getElementById('chipAudioDur')?.closest('.info-chip');
  const totalChipEl = document.getElementById('chipTotal')?.closest('.info-chip');
  if (audioChipEl) audioChipEl.style.display = 'none';
  if (totalChipEl) totalChipEl.style.display = 'none';

  // Phase durations — only phase 0 matters (in wall-clock time)
  phaseDurations = [effDur, 0, 0, 0];
  totalSessionDuration = effDur;

  // Phase timeline chip
  let badge = speed !== 1.0 ? ` <span style="font-size:0.65rem;opacity:0.85;">⚡${speed}x</span>` : '';
  document.getElementById('ph-dur-0').innerHTML = `${effDur ? formatMinSec(effDur) : ''}${badge}`;

  // Hide phases 1–3 and their separator arrows from the timeline
  const timeline = document.getElementById('phaseTimeline');
  if (timeline) {
    Array.from(timeline.children).slice(1).forEach(el => (el.style.display = 'none'));
  }

  document.getElementById('player-panel').style.display = 'block';
}

// ── Regular session info population ─────────────────────────────────────────────

function populateSessionInfo() {
  const s = sessionData;
  const speed1 = Number(s.playback_speed || 1.0);
  const speed2 = Number(s.video2_playback_speed || 1.0);
  const v1Dur = s.video1_duration_seconds !== undefined ? s.video1_duration_seconds : Math.max(0, (s.video_end_seconds || 0) - (s.video_start_seconds || 0));
  const v2Dur = s.video2_duration_seconds !== undefined ? s.video2_duration_seconds : 0;
  const effVideoDur = s.effective_duration_seconds || (Math.round(v1Dur / speed1) + (v2Dur > 0 ? Math.round(v2Dur / speed2) : 0));
  const audioDur = 300;

  updateTitleForSegment();
  document.getElementById('chipDate').textContent = formatDate(s.session_date, s.session_date);

  // Show start - end time range (handles multi-video sessions as well)
  const start1 = s.start_time_display || formatHMS(s.video_start_seconds || 0);
  const end1 = s.end_time_display || formatHMS(s.video_end_seconds || 0);
  let rangeStr = `${start1} – ${end1}`;
  if (s.youtube2_video_id && s.video2_end_seconds > s.video2_start_seconds) {
    const start2 = s.start2_time_display || formatHMS(s.video2_start_seconds || 0);
    const end2 = s.end2_time_display || formatHMS(s.video2_end_seconds || 0);
    rangeStr = `${start1}–${end1} + ${start2}–${end2}`;
  }

  if (speed1 !== 1.0 || (s.youtube2_video_id && speed2 !== 1.0)) {
    const spdTag = (s.youtube2_video_id && speed1 !== speed2) ? `${speed1}x / ${speed2}x` : `${speed1}x`;
    rangeStr += ` (${spdTag})`;
  }
  document.getElementById('chipVideoDur').textContent = rangeStr;

  document.getElementById('chipAudioDur').textContent = '...';
  document.getElementById('chipTotal').textContent = '...';

  // Phase durations in wall-clock seconds (audio will be overwritten by updateSessionDurations())
  phaseDurations = [effVideoDur, audioDur, effVideoDur, audioDur];
  totalSessionDuration = effVideoDur * 2 + audioDur * 2;

  // Phase timeline chips
  let speedBadgeHtml = '';
  if (speed1 !== 1.0 || (s.youtube2_video_id && speed2 !== 1.0)) {
    const spdStr = (s.youtube2_video_id && speed1 !== speed2) ? `${speed1}/${speed2}x` : `${speed1}x`;
    speedBadgeHtml = ` <span style="font-size:0.65rem;opacity:0.85;">⚡${spdStr}</span>`;
  }
  document.getElementById('ph-dur-0').innerHTML = `${formatMinSec(effVideoDur)}${speedBadgeHtml}`;
  document.getElementById('ph-dur-1').textContent = '...';
  document.getElementById('ph-dur-2').innerHTML = `${formatMinSec(effVideoDur)}${speedBadgeHtml}`;
  document.getElementById('ph-dur-3').textContent = '...';

  document.getElementById('player-panel').style.display = 'block';
}

// ── YouTube IFrame API ────────────────────────────────────────────────────────

function loadYouTubeAPI() {
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(tag);
}

let audio1Dur = 0;
let audio2Dur = 0;

function fetchAudioDurations() {
  const a1Id = sessionData.audio1_youtube_id || sessionData.audio2_youtube_id;
  const a2Id = sessionData.audio2_youtube_id || sessionData.audio1_youtube_id;

  if (a1Id) {
    const p1 = new YT.Player('yt-audio1-preview', {
      height: '1', width: '1', videoId: a1Id,
      events: {
        onReady: () => {
          let attempts = 0;
          const check1 = setInterval(() => {
            attempts++;
            if (typeof p1.getDuration === 'function' && p1.getDuration() > 0) {
              audio1Dur = p1.getDuration();
              updateSessionDurations();
              clearInterval(check1);
            } else if (attempts > 20) {
              clearInterval(check1);
            }
          }, 300);
        }
      }
    });
  }

  if (a2Id && a2Id !== a1Id) {
    const p2 = new YT.Player('yt-audio2-preview', {
      height: '1', width: '1', videoId: a2Id,
      events: {
        onReady: () => {
          let attempts = 0;
          const check2 = setInterval(() => {
            attempts++;
            if (typeof p2.getDuration === 'function' && p2.getDuration() > 0) {
              audio2Dur = p2.getDuration();
              updateSessionDurations();
              clearInterval(check2);
            } else if (attempts > 20) {
              clearInterval(check2);
            }
          }, 300);
        }
      }
    });
  }
}

function updateSessionDurations() {
  const d1 = audio1Dur || phaseDurations[1] || 300;
  const d2 = audio2Dur || audio1Dur || phaseDurations[3] || 300;

  phaseDurations[1] = d1;
  phaseDurations[3] = d2;

  const effVideoDur = phaseDurations[0] || (sessionData.effective_duration_seconds || sessionData.video_duration_seconds);
  totalSessionDuration = effVideoDur * 2 + d1 + d2;

  // Update UI chips immediately on page load
  document.getElementById('chipAudioDur').textContent = d1 === d2 ? formatMinSec(d1) : `${formatMinSec(d1)} / ${formatMinSec(d2)}`;
  document.getElementById('chipTotal').textContent = formatMinSec(totalSessionDuration);
  document.getElementById('ph-dur-1').textContent = formatMinSec(d1);
  document.getElementById('ph-dur-3').textContent = formatMinSec(d2);
}

// Called by the YouTube IFrame API once it's ready
window.onYouTubeIframeAPIReady = function () {
  if (is17thMorningMode) {
    fetch17thStepDurations();
  } else if (!isBhaktiMode) {
    fetchAudioDurations();
  }

  const initialVideoId = is17thMorningMode
    ? (seventeenthSteps[0]?.youtube_id || '')
    : sessionData.youtube_video_id;

  player = new YT.Player('yt-player', {
    height: '100%',
    width: '100%',
    videoId: initialVideoId,
    playerVars: {
      autoplay: 0,
      controls: 1,        // Native YouTube player controls with scrubber bar
      fs: 1,              // Enable native fullscreen
      rel: 0,
      modestbranding: 1,
      enablejsapi: 1,
      cc_load_policy: 0   // Captions OFF by default
    },
    events: {
      onReady: onPlayerReady,
      onStateChange: onPlayerStateChange
    }
  });
};

function updateAudioDurationFromPlayer() {
  if (is17thMorningMode || isBhaktiMode) return;
  if (player && typeof player.getDuration === 'function') {
    const realDur = player.getDuration();
    if (realDur && realDur > 0 && (currentPhase === 1 || currentPhase === 3)) {
      phaseDurations[currentPhase] = realDur;

      const dur1 = phaseDurations[1] || 300;
      const dur2 = phaseDurations[3] || 300;
      const effVideoDur = phaseDurations[0] || (sessionData.effective_duration_seconds || sessionData.video_duration_seconds);
      totalSessionDuration = effVideoDur * 2 + dur1 + dur2;

      // Update UI chips
      document.getElementById('chipAudioDur').textContent = dur1 === dur2 ? formatMinSec(dur1) : `${formatMinSec(dur1)} / ${formatMinSec(dur2)}`;
      document.getElementById('chipTotal').textContent = formatMinSec(totalSessionDuration);
      const ph1 = document.getElementById('ph-dur-1');
      if (ph1) ph1.textContent = formatMinSec(dur1);
      const ph3 = document.getElementById('ph-dur-3');
      if (ph3) ph3.textContent = formatMinSec(dur2);
    }
  }
}

function disableCaptions() {
  if (!player) return;
  try {
    if (typeof player.unloadModule === 'function') player.unloadModule('captions');
    if (typeof player.setOption === 'function') player.setOption('captions', 'track', {});
  } catch (err) {}
}

function updateBhaktiDurationFromPlayer() {
  if (!player || typeof player.getDuration !== 'function') return;
  const d = player.getDuration();
  if (d && d > 0) {
    const s = sessionData;
    if (!s.video_end_seconds || s.video_end_seconds === 0) {
      s.video_end_seconds = Math.round(d);
      s.video_duration_seconds = Math.max(0, s.video_end_seconds - (s.video_start_seconds || 0));
      s.video1_duration_seconds = s.video_duration_seconds;
      const speed = Number(s.playback_speed || 1.0);
      const effDur = Math.round(s.video_duration_seconds / (speed || 1.0));
      phaseDurations[0] = effDur;
      totalSessionDuration = effDur;
      document.getElementById('chipVideoDur').textContent = `${formatMinSec(effDur)}${speed !== 1.0 ? ` (${speed}x)` : ''}`;
      let badge = speed !== 1.0 ? ` <span style="font-size:0.65rem;opacity:0.85;">⚡${speed}x</span>` : '';
      document.getElementById('ph-dur-0').innerHTML = `${formatMinSec(effDur)}${badge}`;
    }
  }
}

function onPlayerReady() {
  playerReady = true;
  disableCaptions();
  if (isBhaktiMode) {
    updateBhaktiDurationFromPlayer();
  }
  if (player && typeof player.getIframe === 'function') {
    const iframe = player.getIframe();
    if (iframe) {
      iframe.setAttribute('allow', 'autoplay; encrypted-media; fullscreen; picture-in-picture');
      iframe.setAttribute('allowfullscreen', 'true');
    }
  }

  const beginBtn = document.getElementById('begin-btn');
  beginBtn.textContent = '▶  Begin Session';
  beginBtn.disabled = false;

  const params = new URLSearchParams(window.location.search);
  if (params.get('play') === 'true' || params.get('autoplay') === 'true') {
    beginSession();
  }
}

// ── State change handler ─────────────────────────────────────────────────────

function handleVideoSegmentEnd() {
  if (is17thMorningMode) {
    const step = seventeenthSteps[currentPhase];
    if (step && step.repeat > currentStepPlayCount) {
      // Loop clip for the 2nd time!
      currentStepPlayCount++;
      document.getElementById('phaseDesc').textContent = `Playing (Pass ${currentStepPlayCount} of ${step.repeat})`;
      phaseLoading = true;
      player.seekTo(0, true);
      player.playVideo();
      startTimerTick();
      return;
    }
    currentStepPlayCount = 1;
    nextPhase();
    return;
  }

  const isVideoPhase = currentPhase === 0 || currentPhase === 2;
  const s = sessionData;

  if (isVideoPhase && currentSubPhase === 0 && s.youtube2_video_id && s.video2_end_seconds > s.video2_start_seconds) {
    // Transition seamlessly to Video 2 segment in series!
    currentSubPhase = 1;
    updateTitleForSegment();
    phaseLoading = true;
    player.loadVideoById({
      videoId: s.youtube2_video_id,
      startSeconds: s.video2_start_seconds,
      endSeconds: s.video2_end_seconds
    });
    applyCurrentPlaybackSpeed();
    startTimerTick();
    return;
  }

  // Otherwise, advance to next main phase
  currentSubPhase = 0;
  updateTitleForSegment();
  nextPhase();
}

function applyCurrentPlaybackSpeed() {
  if (!player || typeof player.setPlaybackRate !== 'function') return;
  if (is17thMorningMode) {
    player.setPlaybackRate(1.0);
    return;
  }
  const isVideoPhase = isBhaktiMode || currentPhase === 0 || currentPhase === 2;
  if (isVideoPhase) {
    const s = sessionData || {};
    const speed = (currentSubPhase === 0)
      ? Number(s.playback_speed || 1.0)
      : Number(s.video2_playback_speed || 1.0);
    if (speed && speed > 0) {
      player.setPlaybackRate(speed);
    } else {
      player.setPlaybackRate(1.0);
    }
  } else {
    // Meditation audio phases are always standard 1.0x speed
    player.setPlaybackRate(1.0);
  }
}

let bufferingStallTimeout = null;

function clearBufferingStallTimer() {
  if (bufferingStallTimeout) {
    clearTimeout(bufferingStallTimeout);
    bufferingStallTimeout = null;
  }
}

function recoverBufferingStall() {
  if (!player || !sessionStarted || isPaused) return;
  console.warn('Player buffering stall detected (>12s). Attempting seamless auto-recovery...');

  try {
    const s = sessionData;
    const curTime = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
    const resumeAt = Math.max(0, curTime - 2);

    if (is17thMorningMode) {
      const step = seventeenthSteps[currentPhase];
      if (step?.youtube_id) {
        player.loadVideoById({ videoId: step.youtube_id, startSeconds: resumeAt });
      }
      return;
    }

    if (isBhaktiMode) {
      const opts = { videoId: s.youtube_video_id, startSeconds: resumeAt };
      if (s.video_end_seconds && s.video_end_seconds > (s.video_start_seconds || 0)) {
        opts.endSeconds = s.video_end_seconds;
      }
      player.loadVideoById(opts);
      applyCurrentPlaybackSpeed();
      return;
    }

    const isVideoPhase = currentPhase === 0 || currentPhase === 2;
    if (isVideoPhase) {
      if (currentSubPhase === 0) {
        const startSec = s.video_start_seconds || 0;
        const v1Resume = Math.max(startSec, resumeAt);
        const opts = { videoId: s.youtube_video_id, startSeconds: v1Resume };
        if (s.video_end_seconds && s.video_end_seconds > startSec) {
          opts.endSeconds = s.video_end_seconds;
        }
        player.loadVideoById(opts);
      } else {
        const startSec = s.video2_start_seconds || 0;
        const v2Resume = Math.max(startSec, resumeAt);
        const opts = { videoId: s.youtube2_video_id, startSeconds: v2Resume };
        if (s.video2_end_seconds && s.video2_end_seconds > startSec) {
          opts.endSeconds = s.video2_end_seconds;
        }
        player.loadVideoById(opts);
      }
      applyCurrentPlaybackSpeed();
    } else {
      const audioId = currentPhase === 1 ? (s.audio1_youtube_id || s.audio2_youtube_id) : (s.audio2_youtube_id || s.audio1_youtube_id);
      player.loadVideoById({ videoId: audioId, startSeconds: resumeAt });
      player.setPlaybackRate(1.0);
    }
  } catch (err) {
    console.error('Failed auto-recovering from buffering stall:', err);
  }
}

function onPlayerStateChange(event) {
  if (!sessionStarted) return;

  if (event.data === YT.PlayerState.BUFFERING) {
    if (!bufferingStallTimeout) {
      bufferingStallTimeout = setTimeout(() => {
        bufferingStallTimeout = null;
        recoverBufferingStall();
      }, 12000);
    }
  } else {
    clearBufferingStallTimer();
  }

  if (event.data === YT.PlayerState.PAUSED)  { pauseSession(); }
  if (event.data === YT.PlayerState.PLAYING) {
    phaseLoading = false; // Video is now actively playing
    disableCaptions();
    applyCurrentPlaybackSpeed();
    if (isBhaktiMode) {
      updateBhaktiDurationFromPlayer();
    } else if (!is17thMorningMode && (currentPhase === 1 || currentPhase === 3)) {
      updateAudioDurationFromPlayer();
    }
    resumeSession();
  }
  if (event.data === YT.PlayerState.ENDED) {
    // Ignore ENDED events that occur while a new video is loading
    if (!phaseLoading) {
      handleVideoSegmentEnd();
    }
  }
}

// ── Pause / Resume ────────────────────────────────────────────────────────────────

function pauseSession() {
  if (isPaused || !sessionStarted) return;
  isPaused = true;
  document.getElementById('pauseBadge').style.display = 'inline';
  document.getElementById('countdown').style.opacity = '0.45';
}

function resumeSession() {
  if (!isPaused || !sessionStarted) return;
  isPaused = false;
  document.getElementById('pauseBadge').style.display = 'none';
  document.getElementById('countdown').style.opacity = '1';
}

function togglePlayPause() {
  if (!sessionStarted) return;
  if (isPaused) {
    resumeSession();
  } else {
    pauseSession();
  }
}

function seekBySeconds(delta) {
  if (!player || typeof player.getCurrentTime !== 'function') return;
  const cur = player.getCurrentTime();
  const dur = typeof player.getDuration === 'function' ? player.getDuration() : 0;
  const s = sessionData;
  const isVideoPhase = currentPhase === 0 || currentPhase === 2;

  let minSec = 0;
  let maxSec = dur;

  if (isVideoPhase) {
    if (currentSubPhase === 0) {
      minSec = s.video_start_seconds || 0;
      maxSec = (s.video_end_seconds && s.video_end_seconds > minSec) ? s.video_end_seconds : dur;
    } else {
      minSec = s.video2_start_seconds || 0;
      maxSec = (s.video2_end_seconds && s.video2_end_seconds > minSec) ? s.video2_end_seconds : dur;
    }
  }

  const target = Math.min(maxSec, Math.max(minSec, cur + delta));
  player.seekTo(target, true);
}

function onSeekerClick(e) {
  const track = document.getElementById('seekerTrack');
  if (!track || !player || typeof player.getCurrentTime !== 'function') return;
  const rect = track.getBoundingClientRect();
  const clickX = e.clientX - rect.left;
  const pct = Math.max(0, Math.min(1, clickX / rect.width));

  const isVideoPhase = currentPhase === 0 || currentPhase === 2;
  const s = sessionData;
  const dur = typeof player.getDuration === 'function' ? player.getDuration() : 0;

  let startSec = 0;
  let endSec = dur;

  if (isVideoPhase) {
    if (currentSubPhase === 0) {
      startSec = s.video_start_seconds || 0;
      endSec = (s.video_end_seconds && s.video_end_seconds > startSec) ? s.video_end_seconds : dur;
    } else {
      startSec = s.video2_start_seconds || 0;
      endSec = (s.video2_end_seconds && s.video2_end_seconds > startSec) ? s.video2_end_seconds : dur;
    }
  }

  const targetTime = startSec + pct * (endSec - startSec);
  player.seekTo(targetTime, true);
}

// ── Fullscreen helper ─────────────────────────────────────────────────────────────

function toggleFullScreen() {
  if (document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement) {
    exitFullScreen();
  } else {
    requestFullScreen();
  }
}

function requestFullScreen() {
  const el = document.getElementById('video-container');
  if (!el) return;

  if (el.requestFullscreen) {
    el.requestFullscreen().catch(() => {});
  } else if (el.webkitRequestFullscreen) {
    el.webkitRequestFullscreen().catch(() => {});
  } else if (el.mozRequestFullScreen) {
    el.mozRequestFullScreen().catch(() => {});
  } else if (el.msRequestFullscreen) {
    el.msRequestFullscreen().catch(() => {});
  }
}

function exitFullScreen() {
  if (mouseInactivityTimer) {
    clearTimeout(mouseInactivityTimer);
    mouseInactivityTimer = null;
  }
  document.getElementById('video-container')?.classList.remove('hide-cursor');

  if (document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  } else if (document.webkitExitFullscreen) {
    document.webkitExitFullscreen().catch(() => {});
  } else if (document.mozCancelFullScreen) {
    document.mozCancelFullScreen().catch(() => {});
  } else if (document.msExitFullscreen) {
    document.msExitFullscreen().catch(() => {});
  }
}

// ── Session control ───────────────────────────────────────────────────────────

function jumpToPhase(phaseIndex) {
  if (!playerReady) {
    alert('Player is still loading. Please wait a moment.');
    return;
  }

  if (!sessionStarted) {
    sessionStarted = true;
    document.getElementById('begin-panel').style.display = 'none';
    document.getElementById('running-panel').style.display = 'block';
  }

  startPhase(phaseIndex);
}

function beginSession() {
  if (!playerReady) {
    alert('Player is still loading. Please wait a moment and try again.');
    return;
  }

  requestFullScreen();

  sessionStarted = true;

  document.getElementById('begin-panel').style.display = 'none';
  document.getElementById('running-panel').style.display = 'block';

  startPhase(0);
}

function startPhase(phaseIndex) {
  currentPhase = phaseIndex;
  currentSubPhase = 0;
  currentStepPlayCount = 1;
  updateTitleForSegment();
  phaseLoading = true; // Mark as loading until YT.PlayerState.PLAYING fires

  // Reset pause badge for new phase
  isPaused = false;
  document.getElementById('pauseBadge').style.display = 'none';
  document.getElementById('countdown').style.opacity = '1';

  // ── 17th Monthly Morning Phase Execution ──────────────────────────────────
  if (is17thMorningMode) {
    const step = seventeenthSteps[phaseIndex];
    for (let i = 0; i < seventeenthSteps.length; i++) {
      const el = document.getElementById(`phase-17th-${i}`);
      if (el) {
        el.classList.remove('active', 'done');
        if (i < phaseIndex) el.classList.add('done');
        if (i === phaseIndex) el.classList.add('active');
      }
    }

    document.getElementById('phaseLabel').textContent = `Step ${phaseIndex + 1} — ${step.label}`;
    document.getElementById('phaseDesc').textContent = step.repeat > 1 ? `Playing (Pass 1 of ${step.repeat})` : 'Remaining in this step';
    const countdownEl = document.getElementById('countdown');
    countdownEl.classList.toggle('audio-phase', !!(step && step.type && step.type.startsWith('pause')));

    player.loadVideoById({ videoId: step.youtube_id });
    applyCurrentPlaybackSpeed();
    startTimerTick();
    return;
  }
  // ──────────────────────────────────────────────────────────────────────────

  const phase = PHASES[phaseIndex];
  const s = sessionData;

  // Update timeline UI
  for (let i = 0; i < 4; i++) {
    const el = document.getElementById(`phase-${i}`);
    if (el) {
      el.classList.remove('active', 'done');
      if (i < phaseIndex) el.classList.add('done');
      if (i === phaseIndex) el.classList.add('active');
    }
  }

  // Phase label + countdown class
  document.getElementById('phaseLabel').textContent = phase.label;
  document.getElementById('phaseDesc').textContent = phase.desc;
  const countdownEl = document.getElementById('countdown');
  countdownEl.classList.toggle('audio-phase', phase.type === 'audio');

  if (phase.type === 'video') {
    const videoLoadOpts = {
      videoId: s.youtube_video_id,
      startSeconds: s.video_start_seconds || 0
    };
    if (s.video_end_seconds && s.video_end_seconds > (s.video_start_seconds || 0)) {
      videoLoadOpts.endSeconds = s.video_end_seconds;
    }
    player.loadVideoById(videoLoadOpts);
    applyCurrentPlaybackSpeed();
  } else if (phaseIndex === 1) {
    player.loadVideoById({
      videoId: s.audio1_youtube_id || s.audio2_youtube_id
    });
  } else {
    player.loadVideoById({
      videoId: s.audio2_youtube_id || s.audio1_youtube_id
    });
  }

  startTimerTick();
}

function nextPhase() {
  clearInterval(timerInterval);
  if (is17thMorningMode) {
    if (currentPhase < seventeenthSteps.length - 1) {
      startPhase(currentPhase + 1);
    } else {
      completeSession();
    }
    return;
  }
  // Bhakti is a single-phase session — video end means session complete
  if (isBhaktiMode) {
    completeSession();
    return;
  }
  if (currentPhase < 3) {
    startPhase(currentPhase + 1);
  } else {
    completeSession();
  }
}

function completeSession() {
  clearBufferingStallTimer();
  if (mouseInactivityTimer) {
    clearTimeout(mouseInactivityTimer);
    mouseInactivityTimer = null;
  }
  document.getElementById('video-container')?.classList.remove('hide-cursor');

  clearInterval(timerInterval);
  sessionStarted = false;

  exitFullScreen();

  if (player && typeof player.stopVideo === 'function') {
    player.stopVideo();
  }

  document.getElementById('running-panel').style.display = 'none';
  document.getElementById('complete-panel').style.display = 'block';

  // Customize completion message based on session type
  const subtitleEl = document.getElementById('completeSubtitle');
  if (subtitleEl) {
    if (is17thMorningMode) {
      subtitleEl.textContent = 'Jai Sadgurudev Vandan! The Aanand Tithi session has finished.';
    } else if (isBhaktiMode) {
      subtitleEl.textContent = 'Jai Sadgurudev Vandan! The Bhakti session has finished.';
    } else {
      subtitleEl.textContent = 'Jai Sadgurudev Vandan! The Satshrut session has finished.';
    }
  }

  // Mark all completed phases done
  if (is17thMorningMode) {
    for (let i = 0; i < seventeenthSteps.length; i++) {
      const el = document.getElementById(`phase-17th-${i}`);
      if (el) {
        el.classList.remove('active');
        el.classList.add('done');
      }
    }
  } else {
    const totalPhases = isBhaktiMode ? 1 : 4;
    for (let i = 0; i < totalPhases; i++) {
      const el = document.getElementById(`phase-${i}`);
      if (el) {
        el.classList.remove('active');
        el.classList.add('done');
      }
    }
  }
}

// ── Timer tick (getCurrentTime-based) ─────────────────────────────────────────────────

function startTimerTick() {
  clearInterval(timerInterval);

  timerInterval = setInterval(() => {
    if (!player || typeof player.getCurrentTime !== 'function') return;

    const isVideoPhase = currentPhase === 0 || currentPhase === 2;
    const s = sessionData;

    let endSecs = 0;
    let phaseRemaining = 0;
    let currentSegmentRemaining = 0;

    if (is17thMorningMode) {
      endSecs = (typeof player.getDuration === 'function' ? player.getDuration() : 0);
      const currentTime = player.getCurrentTime();
      currentSegmentRemaining = Math.max(0, endSecs - currentTime);
      phaseRemaining = currentSegmentRemaining;

      document.getElementById('countdown').textContent = formatHMS(phaseRemaining);
      const pct = endSecs > 0 ? Math.min(100, (currentTime / endSecs) * 100) : 0;
      document.getElementById('progressBar').style.width   = `${pct.toFixed(1)}%`;
      document.getElementById('progressLabel').textContent = `${Math.round(pct)}% of step`;
      document.getElementById('elapsedLabel').textContent  = `${formatMinSec(currentTime)} / ${formatMinSec(endSecs)}`;

      if (currentSegmentRemaining <= 0.5 && !isPaused && !phaseLoading && endSecs > 0) {
        clearInterval(timerInterval);
        handleVideoSegmentEnd();
      }
      return;
    }

    if (isVideoPhase) {
      const speed1 = Number(s.playback_speed || 1.0);
      const speed2 = Number(s.video2_playback_speed || 1.0);
      const v1Dur = s.video1_duration_seconds || (s.video_end_seconds > s.video_start_seconds ? (s.video_end_seconds - s.video_start_seconds) : 0);
      const v2Dur = s.video2_duration_seconds || 0;
      const curDur = typeof player.getDuration === 'function' ? player.getDuration() : 0;

      const currentTime = player.getCurrentTime();

      if (currentSubPhase === 0) {
        endSecs = (s.video_end_seconds && s.video_end_seconds > (s.video_start_seconds || 0))
          ? s.video_end_seconds
          : curDur;
        currentSegmentRemaining = Math.max(0, endSecs - currentTime);
        const wallV1Remaining = currentSegmentRemaining / (speed1 || 1.0);
        const wallV2Remaining = v2Dur / (speed2 || 1.0);
        phaseRemaining = wallV1Remaining + wallV2Remaining;
      } else {
        endSecs = (s.video2_end_seconds && s.video2_end_seconds > (s.video2_start_seconds || 0))
          ? s.video2_end_seconds
          : curDur;
        currentSegmentRemaining = Math.max(0, endSecs - currentTime);
        phaseRemaining = currentSegmentRemaining / (speed2 || 1.0);
      }
    } else {
      endSecs = (typeof player.getDuration === 'function' ? player.getDuration() : 0);
      const currentTime = player.getCurrentTime();
      currentSegmentRemaining = Math.max(0, endSecs - currentTime);
      phaseRemaining = currentSegmentRemaining;
    }

    // Dynamic duration fallback if totalSessionDuration wasn't known up front (e.g. full video)
    if (totalSessionDuration === 0 && endSecs > 0) {
      totalSessionDuration = endSecs;
      phaseDurations[currentPhase] = endSecs;
    }

    // Countdown always reflects actual video/audio position
    document.getElementById('countdown').textContent = formatHMS(phaseRemaining);

    // Overall session progress
    const completedSecs  = phaseDurations.slice(0, currentPhase).reduce((a, b) => a + b, 0);
    const effectivePhaseDur = phaseDurations[currentPhase] || endSecs || 1;
    const currentElapsed = Math.max(0, effectivePhaseDur - phaseRemaining);
    const sessionElapsed = completedSecs + currentElapsed;
    const effectiveTotal = totalSessionDuration || endSecs || 1;
    const pct = Math.min(100, (sessionElapsed / effectiveTotal) * 100);

    document.getElementById('progressBar').style.width    = `${pct.toFixed(1)}%`;
    document.getElementById('progressLabel').textContent  = `${Math.round(pct)}% complete`;
    document.getElementById('elapsedLabel').textContent   = `${formatMinSec(sessionElapsed)} elapsed`;

    // Advance segment/phase when actual position reaches the configured end (and not paused/loading)
    if (currentSegmentRemaining <= 0.5 && !isPaused && !phaseLoading && endSecs > 0) {
      clearInterval(timerInterval);
      handleVideoSegmentEnd();
    }
  }, 500);
}

// ── Fullscreen mouse auto-hide ───────────────────────────────────────────────
let mouseInactivityTimer = null;

function resetMouseInactivityTimer() {
  const vc = document.getElementById('video-container');
  if (!vc) return;

  const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
  if (!isFs) {
    vc.classList.remove('hide-cursor');
    if (mouseInactivityTimer) {
      clearTimeout(mouseInactivityTimer);
      mouseInactivityTimer = null;
    }
    return;
  }

  vc.classList.remove('hide-cursor');
  if (mouseInactivityTimer) clearTimeout(mouseInactivityTimer);

  mouseInactivityTimer = setTimeout(() => {
    const stillFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
    if (stillFs) {
      vc.classList.add('hide-cursor');
    }
  }, 3000);
}

document.addEventListener('mousemove', resetMouseInactivityTimer);
document.addEventListener('fullscreenchange', () => {
  const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
  if (!isFs) {
    if (mouseInactivityTimer) clearTimeout(mouseInactivityTimer);
    document.getElementById('video-container')?.classList.remove('hide-cursor');
  }
});

// ── Keyboard Shortcuts ────────────────────────────────────────────────────────

document.addEventListener('keydown', function (e) {
  if (!sessionStarted) return;
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;

  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    seekBySeconds(-10);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    seekBySeconds(10);
  } else if (e.code === 'Space' || e.key === 'k' || e.key === 'K') {
    e.preventDefault();
    togglePlayPause();
  } else if (e.key === 'f' || e.key === 'F') {
    e.preventDefault();
    toggleFullScreen();
  }
});

// ── Kick off ──────────────────────────────────────────────────────────────────

// Bust bfcache: if the browser restores this page from back-forward cache
// the old JS state (sessionData, player, timer) would be stale. Force a
// hard reload so the session is always freshly fetched.
window.addEventListener('pageshow', function (e) {
  if (e.persisted) {
    window.location.reload();
  }
});

document.addEventListener('DOMContentLoaded', function () {
  const beginBtn = document.getElementById('begin-btn');
  beginBtn.disabled = true;
  beginBtn.textContent = 'Loading player…';

  loadSession();
});
