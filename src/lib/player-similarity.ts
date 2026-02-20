export const calculateSimilarity = (str1: string, str2: string): number => {
  if (!str1 || !str2) return 0

  const s1 = str1.toLowerCase().trim()
  const s2 = str2.toLowerCase().trim()

  if (s1 === s2) return 100

  const set1 = new Set(s1)
  const set2 = new Set(s2)
  const intersection = new Set([...set1].filter((x) => set2.has(x)))
  const union = new Set([...set1, ...set2])

  return (intersection.size / union.size) * 100
}
