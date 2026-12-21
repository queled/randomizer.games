/**
 * The text of an HTML fragment without its tags. The removal is repeated until
 * nothing changes, so a tag split by another one ("<scr<b>ipt>") does not
 * come back once the inner tag is gone.
 */
function removeTags(html) {
  let text = String(html || '');
  let previous;
  do {
    previous = text;
    text = text.replace(/<[^>]*>/g, '');
  } while (text !== previous);
  return text;
}

module.exports = { removeTags };
