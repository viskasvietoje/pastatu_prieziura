/** Luminor statements lose the space in names: "HannaDapshevichute" → "Hanna Dapshevichute". */
export const spacedPayer = (payer: string) => payer.replace(/(?<=[a-ząčęėįšųūž])(?=[A-ZĄČĘĖĮŠŲŪŽ])/g, " ");
