/* Small helpers shared by the game page and the answer sheet. */

export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'data') Object.assign(node.dataset, value);
    else if (key.startsWith('aria-') || key === 'for') node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.filter((child) => child !== null));
  return node;
}

/** GitHub Pages sites of one account share an origin, so every key is prefixed. */
export const store = {
  read(key) {
    try {
      return JSON.parse(localStorage.getItem(`name-that-tune.${key}`));
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(`name-that-tune.${key}`, JSON.stringify(value));
    } catch {
      console.warn('This browser is not saving, so a refresh will lose your place.');
    }
  },
};
