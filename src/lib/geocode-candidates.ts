/**
 * Zoekopdrachten voor één adres, van precies naar ruw. Een tikfout in de gemeente, een ontbrekende gemeente of een
 * onbekende schrijfwijze van de straat mag er nooit toe leiden dat een taak zonder kilometers blijft: als laatste
 * stap volstaat de postcode (het centrum van die gemeente).
 */
export function geocodeCandidates(q: string): string[] {
  const full = q.trim();
  // "bus 2" en "13/0101" weg, zonder de komma erachter mee te nemen.
  const noBus = full.replace(/\s*\b(bus|bte|boîte|box)\s*[^\s,]+/gi, "").replace(/(\d+)\s*[a-z]?\s*\/\s*[^\s,]+/gi, "$1");
  const [first, ...rest] = noBus.split(",");
  const city = rest.join(",").trim();
  const street = (first ?? "").replace(/\s*\d+\S*\s*$/, "").trim();
  const tail = city || noBus;
  const nl = tail.match(/\b(\d{4})\s?([A-Z]{2})\b/);
  const be = tail.match(/\b(\d{4})\b/);
  const postal = nl ? `${nl[1]} ${nl[2]}` : be ? be[1] : null;
  const country = nl ? "Nederland" : "België";
  return [...new Set([
    full,
    noBus,
    city && street ? `${street}, ${city}` : "",
    postal && street ? `${street}, ${postal}` : "",
    city,
    postal ? `${postal}, ${country}` : "",
  ].map((x) => x.trim()).filter(Boolean))];
}
