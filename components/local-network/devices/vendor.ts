// Manufacturer names arrive as registered with the IEEE ("Realme Chongqing
// Mobile Telecommunications Corp.,Ltd."). A list row needs the brand, so this
// keeps the part before the first comma, drops parenthesised places and peels
// legal-form and generic words off the end. The full name stays available for a
// title attribute.

const TRAILING = new Set([
  "inc", "inc.", "corp", "corp.", "corporation", "co", "co.", "ltd", "ltd.",
  "llc", "gmbh", "ag", "sa", "s.a.", "plc", "limited", "company",
  "technology", "technologies", "electronics", "branch",
]);

export function shortVendor(vendor: string): string {
  let name = vendor.split(",")[0] ?? vendor;
  name = name.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const words = name.split(" ");
  while (words.length > 1 && TRAILING.has(words[words.length - 1].toLowerCase())) {
    words.pop();
  }
  const short = words.join(" ").trim();
  return short === "" ? vendor.trim() : short;
}
