export function handleFullscreenKey(event, fullscreen, setFullscreen, dialogOpen) {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  if (event.key === 'F11') {
    event.preventDefault();
    if (!event.repeat) setFullscreen(!fullscreen);
    return true;
  }
  if (event.key === 'Escape' && fullscreen && !dialogOpen) {
    event.preventDefault();
    setFullscreen(false);
    return true;
  }
  return false;
}

export function handleRecolorKey(event, recolor) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
    || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'r') return false;
  event.preventDefault();
  recolor();
  return true;
}

export function createKeyboardScroll(reducedMotion) {
  const tapPixels = 24;
  const tapDuration = 150;
  const accelerationDuration = 750;
  const maxHoldPixels = 80;
  let motion;
  let frame;

  function stop() {
    cancelAnimationFrame(frame);
    motion = null;
  }

  function tick(now) {
    const { viewport, direction, start, from, instant } = motion;
    const elapsed = now - start;
    const progress = Math.max(0, Math.min(1, elapsed / tapDuration));
    if (progress < 1) {
      if (!instant) viewport.scrollTop = from + (motion.target - from) * (1 - (1 - progress) ** 2);
    } else {
      if (motion.held) {
        const ramp = Math.min(1, (elapsed - tapDuration) / accelerationDuration);
        const pixels = tapPixels + (maxHoldPixels - tapPixels) * ramp;
        const frameTime = Math.min(now - motion.last, 32);
        motion.target = clamp(viewport, motion.target + direction * pixels * frameTime / tapDuration);
      }
      viewport.scrollTop = motion.target;
      if (!motion.held) {
        stop();
        return;
      }
    }
    motion.last = Math.max(now, start + tapDuration);
    frame = requestAnimationFrame(tick);
  }

  function clamp(viewport, top) {
    return Math.max(0, Math.min(top, viewport.scrollHeight - viewport.clientHeight));
  }

  return {
    press(viewport, direction, repeat) {
      if (repeat) return;
      const from = viewport.scrollTop;
      let step = direction * tapPixels;
      if (motion?.viewport === viewport) {
        const remaining = motion.target - from;
        if (motion.direction === direction || Math.abs(remaining) < tapPixels) step += remaining;
      }
      const target = clamp(viewport, from + step);
      stop();
      const now = performance.now();
      const instant = reducedMotion.matches;
      motion = { viewport, direction, start: now, from, target, last: now + tapDuration, held: true, instant };
      if (instant) viewport.scrollTop = target;
      frame = requestAnimationFrame(tick);
    },
    release(key) {
      if (!motion || key.toLowerCase() !== (motion.direction === 1 ? 'j' : 'k')) return;
      motion.held = false;
      if (motion.instant) stop();
    },
    stop,
  };
}

export function handleReaderKey(event, scroll, changePage, selectPage) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
    || event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  const dialog = event.target.closest('dialog');
  if (event.ctrlKey || event.metaKey) {
    if (!dialog && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selectPage();
    }
    return;
  }
  if (dialog && (dialog.id !== 'answer-dialog' || (event.key !== 'j' && event.key !== 'k'))) return;

  if (event.key === 'j' || event.key === 'k') {
    event.preventDefault();
    scroll(event.key === 'j' ? 1 : -1, event.repeat);
  } else if (event.key === 'h' || event.key === 'ArrowLeft') {
    event.preventDefault();
    changePage(-1);
  } else if (event.key === 'l' || event.key === 'ArrowRight') {
    event.preventDefault();
    changePage(1);
  }
}
