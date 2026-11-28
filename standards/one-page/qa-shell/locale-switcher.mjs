export function currentScreen(frame) {
  return frame.contentDocument?.querySelector('[data-screen].is-current')?.id;
}

export async function restoreScreen(frame, target, sendKey) {
  const doc = frame.contentDocument;
  const wanted = doc.getElementById(target);
  if (!wanted?.matches('[data-screen]')) throw new Error('当前语言没有对应屏');
  const order = [...wanted.closest('[data-device]').querySelectorAll('[data-screen]')].map((node) => node.id);
  const index = order.indexOf(target);
  const deadline = performance.now() + 5000;
  while (frame.contentDocument === doc && performance.now() < deadline) {
    const current = order.indexOf(currentScreen(frame));
    if (current === index) return;
    if (current !== -1) sendKey(index > current ? 'PageDown' : 'PageUp');
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  throw new Error('未能恢复目标屏');
}
