// Return plain text for React. Keep visible punctuation, including < and >.
export function displayValue(value, kind) {
  if (value == null) return '?';
  if (kind === 'char') {
    if (value === ' ') return '␠';
    if (value === '\0') return '\\0';
    if (value === '\x7f') return '\\x7F';
    if (value.length === 1) return JSON.stringify(value).slice(1, -1);
  }
  return kind === 'string' ? JSON.stringify(value) : String(value);
}
