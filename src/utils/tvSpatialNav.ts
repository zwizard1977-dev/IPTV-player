export type NavDirection = 'up' | 'down' | 'left' | 'right';

const FOCUSABLE_SELECTOR = [
  'button:not(:disabled)',
  'a[href]',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[role="button"]:not([aria-disabled="true"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function isTextInputElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const t = (el as HTMLInputElement).type;
    return (
      t !== 'checkbox' &&
      t !== 'radio' &&
      t !== 'button' &&
      t !== 'submit' &&
      t !== 'range'
    );
  }
  return (el as HTMLElement).isContentEditable === true;
}

export function isElementVisible(el: HTMLElement): boolean {
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') {
    return false;
  }
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

export function getAllFocusable(): HTMLElement[] {
  const modalRoot = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement | null;
  const root: ParentNode = modalRoot || document;
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    const tabIdx = el.getAttribute('tabindex');
    if (tabIdx === '-1') return false;
    return isElementVisible(el);
  });
}

export function findPreferredInitialTvFocus(): HTMLElement | null {
  const candidates = getAllFocusable();
  if (candidates.length === 0) return null;
  return (
    candidates.find((el) => el.dataset.channelRow === 'true' && el.dataset.selected === 'true') ||
    candidates.find((el) => el.dataset.categoryBtn === 'true' && el.getAttribute('aria-current') === 'true') ||
    candidates.find((el) => el.dataset.channelRow === 'true') ||
    candidates.find((el) => el.dataset.categoryBtn === 'true') ||
    candidates.find((el) => el.id === 'wizard-video-player') ||
    candidates.find((el) => el.dataset.topbarBtn === 'true' && el.getAttribute('aria-current') === 'page') ||
    candidates[0]
  );
}

function getScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement || null;
  while (cur && cur !== document.body) {
    const style = getComputedStyle(cur);
    if (/(auto|scroll)/.test(style.overflowY) || /(auto|scroll)/.test(style.overflowX)) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

export function focusElementForTv(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
  } catch {
    el.scrollIntoView(false);
  }
  return true;
}

export function findNextFocusableInDirection(
  current: HTMLElement | null,
  direction: NavDirection,
): HTMLElement | null {
  const candidates = getAllFocusable();
  if (candidates.length === 0) return null;

  if (!current || !isElementVisible(current)) {
    return findPreferredInitialTvFocus();
  }

  const curRect = current.getBoundingClientRect();
  const curCx = curRect.left + curRect.width / 2;
  const curCy = curRect.top + curRect.height / 2;
  const curScrollParent = getScrollParent(current);

  let bestEl: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    if (cand === current) continue;
    const r = cand.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    const dx = cx - curCx;
    const dy = cy - curCy;

    let primaryDist = 0;
    let secondaryDist = 0;
    let overlapsOrtho = false;

    if (direction === 'up') {
      if (r.bottom > curRect.top + 4 && cy >= curCy - 2) continue;
      primaryDist = Math.max(1, curCy - cy);
      secondaryDist = Math.abs(dx);
      overlapsOrtho = r.right > curRect.left && r.left < curRect.right;
    } else if (direction === 'down') {
      if (r.top < curRect.bottom - 4 && cy <= curCy + 2) continue;
      primaryDist = Math.max(1, cy - curCy);
      secondaryDist = Math.abs(dx);
      overlapsOrtho = r.right > curRect.left && r.left < curRect.right;
    } else if (direction === 'left') {
      if (r.right > curRect.left + 4 && cx >= curCx - 2) continue;
      primaryDist = Math.max(1, curCx - cx);
      secondaryDist = Math.abs(dy);
      overlapsOrtho = r.bottom > curRect.top && r.top < curRect.bottom;
    } else {
      if (r.left < curRect.right - 4 && cx <= curCx + 2) continue;
      primaryDist = Math.max(1, cx - curCx);
      secondaryDist = Math.abs(dy);
      overlapsOrtho = r.bottom > curRect.top && r.top < curRect.bottom;
    }

    const candScrollParent = getScrollParent(cand);
    const sameScrollContainer =
      curScrollParent !== null && candScrollParent === curScrollParent;

    const containerBonus =
      (direction === 'up' || direction === 'down') && sameScrollContainer ? 0.55 : 1.0;
    const alignBonus = overlapsOrtho ? 0.65 : 1.35;
    const score = (primaryDist + secondaryDist * 2.1) * alignBonus * containerBonus;

    if (score < bestScore) {
      bestScore = score;
      bestEl = cand;
    }
  }

  return bestEl;
}

export function isOkRemoteKey(e: KeyboardEvent): boolean {
  const nativeCode = e.keyCode;
  return (
    e.key === 'Enter' ||
    e.key === 'NumpadEnter' ||
    e.key === 'Select' ||
    nativeCode === 23 || // Android KEYCODE_DPAD_CENTER
    nativeCode === 13 ||
    nativeCode === 66 // Android KEYCODE_ENTER
  );
}
