/**
 * Zero-dependency Remark plugin converting inline `^[sidenote text]`
 * into accessible, zero-JS Tufte-style responsive sidenotes:
 *  - Desktop (>= 1180px): floated right-margin sidenote
 *  - Mobile/Tablet (< 1180px): collapsible inline note via checkbox toggle
 */

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineSidenoteMarkup(raw) {
  let html = escapeHtml(raw.trim());
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  return html;
}

export function remarkSidenotes() {
  return (tree) => {
    let counter = 0;

    function transformChildren(node) {
      if (!node || !Array.isArray(node.children)) return;
      if (node.type === 'code' || node.type === 'inlineCode') return;

      const nextChildren = [];
      for (const child of node.children) {
        if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('^[')) {
          const text = child.value;
          const regex = /\^\[([^\]]+)\]/g;
          let lastIndex = 0;
          let match;
          while ((match = regex.exec(text)) !== null) {
            if (match.index > lastIndex) {
              nextChildren.push({ type: 'text', value: text.slice(lastIndex, match.index) });
            }
            counter += 1;
            const id = `sn-${counter}`;
            const noteHtml = renderInlineSidenoteMarkup(match[1]);
            nextChildren.push({
              type: 'html',
              value:
                `<span class="sidenote-wrapper">` +
                `<input type="checkbox" id="${id}" class="sidenote-toggle" />` +
                `<label for="${id}" class="sidenote-number" aria-label="展开旁注 ${counter}">${counter}</label>` +
                `<span class="sidenote" role="note"><span class="sidenote-label">${counter}.</span>${noteHtml}</span>` +
                `</span>`,
            });
            lastIndex = match.index + match[0].length;
          }
          if (lastIndex < text.length) {
            nextChildren.push({ type: 'text', value: text.slice(lastIndex) });
          }
        } else {
          transformChildren(child);
          nextChildren.push(child);
        }
      }
      node.children = nextChildren;
    }

    transformChildren(tree);
  };
}
