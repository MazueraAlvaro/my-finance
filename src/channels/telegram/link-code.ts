// Ten characters of the alphabet the API draws codes from: base32 without
// 0, O, 1 and I.
const SHAPE = /^[A-HJ-NP-Z2-9]{10}$/i;

// Hyphens are how the app groups a code; a person may type them or not.
export function isLinkCodeShaped(text: string): boolean {
  return SHAPE.test(text.trim().replace(/-/g, ''));
}
