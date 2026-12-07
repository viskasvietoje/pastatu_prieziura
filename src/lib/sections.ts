/** "A1-02" → "A": the building section (korpusas) is the project number's first letter. */
export const sectionOf = (projectNumber: string | null | undefined): string | null =>
  /^[A-Za-zĄČĘĖĮŠŲŪŽąčęėįšųūž]/.exec(projectNumber?.trim() ?? "")?.[0].toUpperCase() ?? null;
