// Which licence a skill is under, from the words of its licence file or its SKILL.md's `license` field.
//
// A skill travels with the licence it was published under, and a skill without one may not be copied at all.
// So before ghost installs a skill from somewhere else, it looks for the licence's own words, in this order:
// a LICENSE, LICENCE, COPYING or NOTICE file in the skill's folder; the SKILL.md's `license` field when it
// is an SPDX identifier; a licence file at the top of the repository it came from. The first that says
// something decides. Words that restrict use (non-commercial, proprietary, no redistribution) always win, so
// a "source-available" skill in a repository that is otherwise MIT is not read as MIT.
//
// This reads the standard texts' own fixed sentences. It is not a lawyer: an unusual licence is `unknown`,
// and unknown is never allowed.

// Licences that let anyone copy and use a skill, with a notice at most. Share-alike and copyleft ones (CC-BY-SA,
// MPL, GPL) are recognised but are not here: add them to a lock's `allow` when you mean to.
export const PERMISSIVE = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense", "CC0-1.0", "CC-BY-4.0"]

// Words that make a licence not a free one, whatever else the file says.
const RESTRICTED = [
  /\bnon[- ]?commercial\b/i,
  /\bproprietary\b/i,
  /\bsource[- ]available\b/i,
  /\ball rights reserved\b/i,
  /\bmay not (?:be )?(?:copy|copied|distribut|redistribut|modif)/i,
  /\bFunctional Source License\b/i,
  /\bBusiness Source License\b/i,
  /\bServer Side Public License\b/i,
  /\bSustainable Use License\b/i,
  /\bElastic License\b/i,
]

// [SPDX id, test] in order: the more specific first (an AGPL text also says "General Public License").
const TEXTS = [
  ["AGPL-3.0", (t) => /GNU AFFERO GENERAL PUBLIC LICENSE/i.test(t)],
  ["LGPL-3.0", (t) => /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3/i.test(t)],
  ["LGPL-2.1", (t) => /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/i.test(t)],
  ["GPL-3.0", (t) => /GNU GENERAL PUBLIC LICENSE\s+Version 3/i.test(t)],
  ["GPL-2.0", (t) => /GNU GENERAL PUBLIC LICENSE\s+Version 2/i.test(t)],
  ["MPL-2.0", (t) => /Mozilla Public License,?\s+(?:Version|v\.?)\s*2\.0/i.test(t)],
  ["Apache-2.0", (t) => /Apache License,?\s+Version 2\.0/i.test(t)],
  ["CC-BY-NC-4.0", (t) => /Attribution[- ]NonCommercial/i.test(t)],
  ["CC-BY-ND-4.0", (t) => /Attribution[- ]NoDerivatives/i.test(t)],
  ["CC-BY-SA-4.0", (t) => /Attribution[- ]ShareAlike 4\.0/i.test(t)],
  ["CC-BY-4.0", (t) => /Attribution 4\.0 International/i.test(t)],
  ["CC0-1.0", (t) => /CC0 1\.0 Universal/i.test(t)],
  ["Unlicense", (t) => /This is free and unencumbered software released into the public domain/i.test(t)],
  ["0BSD", (t) => /Permission to use, copy, modify, and\/or distribute this software for any\s+purpose with or without fee is hereby granted\.\s+THE SOFTWARE IS PROVIDED/i.test(t)],
  ["ISC", (t) => /Permission to use, copy, modify, and\/or distribute this software for any\s+purpose with or without fee is hereby granted, provided that the above\s+copyright notice/i.test(t)],
  ["MIT", (t) => /Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(t)],
  ["BSD-3-Clause", (t) => /Redistribution and use in source and binary forms/i.test(t) && /Neither the name/i.test(t)],
  ["BSD-2-Clause", (t) => /Redistribution and use in source and binary forms/i.test(t)],
]

const SPDX = new Set([...TEXTS.map(([id]) => id)])
const FILE_RE = /^(?:LICEN[CS]E|COPYING|NOTICE)(?:[._-][A-Za-z0-9.-]*)?$/i

export const isLicenceFile = (name) => FILE_RE.test(name)

// The licence in a licence file's words: an SPDX id, "restricted" or null when the words are not known.
export function fromText(text) {
  const words = String(text).replace(/\s+/g, " ")
  // The standard texts name their own conditions; a restriction in another file's words wins over all.
  const restricted = RESTRICTED.some((re) => re.test(words))
  for (const [id, test] of TEXTS) {
    if (!test(words)) continue
    // A permissive text with restricting words added ("MIT, but not for commercial use") is not permissive.
    // The GPL's own preamble speaks of proprietary programs, so copyleft texts are read as they are.
    return restricted && PERMISSIVE.includes(id) ? "restricted" : id
  }
  return restricted ? "restricted" : null
}

// The licence a SKILL.md's `license` field names, when it is an SPDX id (or one of a few common spellings),
// "restricted" when it says so, else null ("Complete terms in LICENSE.txt" points at the file instead).
export function fromField(value) {
  if (typeof value !== "string" || !value.trim()) return null
  const field = value.trim()
  if (RESTRICTED.some((re) => re.test(field))) return "restricted"
  const spelled = { "apache 2.0": "Apache-2.0", "apache-2": "Apache-2.0", "apache 2": "Apache-2.0", "mit license": "MIT", "bsd-3": "BSD-3-Clause", "bsd-2": "BSD-2-Clause", cc0: "CC0-1.0" }
  const exact = [...SPDX].find((id) => id.toLowerCase() === field.toLowerCase())
  return exact ?? spelled[field.toLowerCase()] ?? null
}

// The skill's licence and where it was read: { licence, from } or { licence: null, from: null }.
// `files` are the skill's own [{ name, data }]; `field` its SKILL.md `license`; `rootFiles` the licence
// files at the top of the repository it came from.
export function detect({ files = [], field, rootFiles = [] }) {
  for (const file of files.filter((f) => !f.name.includes("/") && isLicenceFile(f.name))) {
    const found = fromText(file.data.toString("utf8"))
    if (found) return { licence: found, from: file.name }
  }
  const named = fromField(field)
  if (named) return { licence: named, from: "SKILL.md license" }
  for (const file of rootFiles.filter((f) => isLicenceFile(f.name))) {
    const found = fromText(file.data.toString("utf8"))
    if (found) return { licence: found, from: `repository ${file.name}` }
  }
  return { licence: null, from: null }
}
