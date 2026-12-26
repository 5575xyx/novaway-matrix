// Theme status tokens can resolve to the same hue. Keep menu actions distinct in either scheme.
export const promptMenuIconColors = {
  indigo: "light-dark(#5354cf, #a5b4fc)",
  blue: "light-dark(#176de4, #69acff)",
  cyan: "light-dark(#008eaf, #43d3f6)",
  teal: "light-dark(#009381, #42d9bd)",
  green: "light-dark(#13933e, #57d981)",
  lime: "light-dark(#709213, #b5d958)",
  amber: "light-dark(#c17a00, #ffc555)",
  copper: "light-dark(#a65628, #ecac83)",
  coral: "light-dark(#e85324, #ff936f)",
  red: "light-dark(#d93850, #ff7c8a)",
  pink: "light-dark(#cf328a, #fa83c1)",
  magenta: "light-dark(#b339c2, #e38df1)",
  violet: "light-dark(#8244d6, #bd96ff)",
} as const

export type PromptMenuIconTone = keyof typeof promptMenuIconColors
