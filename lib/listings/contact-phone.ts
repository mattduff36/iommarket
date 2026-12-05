/** Only the dealer's published contact field is offered on listings. */
export function contactPhone(value?: string | null) {
  const label = value?.trim();
  if (!label || !/^\+?[\d ().-]+$/.test(label)) return null;
  const dial = label.replace(/^(\+44|0044)\s*\(0\)/, "$1").replace(/[ ().-]/g, "");
  if (!/^\+?\d{6,15}$/.test(dial)) return null;

  const local = /^(01624|07\d{3})(\d{6})$/.exec(dial);
  const international = /^(?:\+44|0044)(1624|7\d{3})(\d{6})$/.exec(dial);
  let display = label;
  if (local) display = `${local[1]} ${local[2]}`;
  if (international) display = `+44 ${international[1]} ${international[2]}`;
  return { label: display, href: `tel:${dial}` };
}
