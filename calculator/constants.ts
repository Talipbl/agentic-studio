export interface ConstantDefinition {
  readonly symbol: string;
  readonly name: string;
  readonly value: number;
  readonly unit: string;
  readonly category: "math" | "physics";
  readonly description: string;
}

export const MATH_CONSTANTS = {
  pi: {
    symbol: "pi",
    name: "Pi",
    value: Math.PI,
    unit: "1",
    category: "math",
    description: "Çemberin çevresinin çapına oranı (π)",
  },
  e: {
    symbol: "e",
    name: "Euler sayısı",
    value: Math.E,
    unit: "1",
    category: "math",
    description: "Doğal logaritma tabanı (e)",
  },
  tau: {
    symbol: "tau",
    name: "Tau",
    value: 2 * Math.PI,
    unit: "1",
    category: "math",
    description: "2π sabiti (τ)",
  },
  phi: {
    symbol: "phi",
    name: "Altın oran",
    value: (1 + Math.sqrt(5)) / 2,
    unit: "1",
    category: "math",
    description: "Altın oran (φ = (1 + √5) / 2)",
  },
} as const satisfies Record<string, ConstantDefinition>;

/**
 * CODATA SI fizik sabitleri (tek merkezi kaynak).
 */
export const PHYSICS_CONSTANTS = {
  c: {
    symbol: "c",
    name: "Işık hızı (boşlukta)",
    value: 299_792_458,
    unit: "m/s",
    category: "physics",
    description: "Boşlukta ışık hızı (tam SI tanımı)",
  },
  g: {
    symbol: "g",
    name: "Standart yerçekimi ivmesi",
    value: 9.80665,
    unit: "m/s^2",
    category: "physics",
    description: "Standart yerçekimi ivmesi",
  },
  G: {
    symbol: "G",
    name: "Evrensel kütleçekim sabiti",
    value: 6.67430e-11,
    unit: "m^3/(kg*s^2)",
    category: "physics",
    description: "Newton kütleçekim sabiti (CODATA)",
  },
  h: {
    symbol: "h",
    name: "Planck sabiti",
    value: 6.62607015e-34,
    unit: "J*s",
    category: "physics",
    description: "Planck sabiti (tam SI tanımı)",
  },
  hbar: {
    symbol: "hbar",
    name: "İndirgenmiş Planck sabiti",
    value: 6.62607015e-34 / (2 * Math.PI),
    unit: "J*s",
    category: "physics",
    description: "h / (2π)",
  },
  k_B: {
    symbol: "k_B",
    name: "Boltzmann sabiti",
    value: 1.380649e-23,
    unit: "J/K",
    category: "physics",
    description: "Boltzmann sabiti (tam SI tanımı)",
  },
  N_A: {
    symbol: "N_A",
    name: "Avogadro sabiti",
    value: 6.02214076e23,
    unit: "1/mol",
    category: "physics",
    description: "Avogadro sabiti (tam SI tanımı)",
  },
  R: {
    symbol: "R",
    name: "Molar gaz sabiti",
    value: 8.314462618,
    unit: "J/(mol*K)",
    category: "physics",
    description: "İdeal gaz sabiti (N_A * k_B)",
  },
  e: {
    symbol: "e",
    name: "Temel elektrik yükü",
    value: 1.602176634e-19,
    unit: "C",
    category: "physics",
    description: "Temel yük (tam SI tanımı; matematik ifadelerinde q_e olarak kullanılır)",
  },
  k_e: {
    symbol: "k_e",
    name: "Coulomb sabiti",
    value: 8.9875517923e9,
    unit: "N*m^2/C^2",
    category: "physics",
    description: "Elektrostatik kuvvet sabiti (1 / (4πε₀))",
  },
  epsilon_0: {
    symbol: "epsilon_0",
    name: "Boşluk elektrik geçirgenliği",
    value: 8.8541878128e-12,
    unit: "F/m",
    category: "physics",
    description: "Vakum dielektrik sabiti (ε₀)",
  },
  mu_0: {
    symbol: "mu_0",
    name: "Boşluk manyetik geçirgenliği",
    value: 1.25663706212e-6,
    unit: "N/A^2",
    category: "physics",
    description: "Vakum manyetik geçirgenliği (μ₀)",
  },
  m_e: {
    symbol: "m_e",
    name: "Elektron kütlesi",
    value: 9.1093837015e-31,
    unit: "kg",
    category: "physics",
    description: "Elektron durgun kütlesi",
  },
  m_p: {
    symbol: "m_p",
    name: "Proton kütlesi",
    value: 1.67262192369e-27,
    unit: "kg",
    category: "physics",
    description: "Proton durgun kütlesi",
  },
  sigma: {
    symbol: "sigma",
    name: "Stefan-Boltzmann sabiti",
    value: 5.670374419e-8,
    unit: "W/(m^2*K^4)",
    category: "physics",
    description: "Siyah cisim ışıma sabiti (σ)",
  },
} as const satisfies Record<string, ConstantDefinition>;

/**
 * Matematik ifade ayrıştırıcısında tanınan sabitler.
 * Çakışma önleme: 'e' Euler sayısıdır; temel elektrik yükü 'q_e' veya 'e_charge' ile erişilir.
 */
export const EXPRESSION_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  pi: MATH_CONSTANTS.pi.value,
  PI: MATH_CONSTANTS.pi.value,
  e: MATH_CONSTANTS.e.value,
  E: MATH_CONSTANTS.e.value,
  tau: MATH_CONSTANTS.tau.value,
  phi: MATH_CONSTANTS.phi.value,
  c: PHYSICS_CONSTANTS.c.value,
  g: PHYSICS_CONSTANTS.g.value,
  G: PHYSICS_CONSTANTS.G.value,
  h: PHYSICS_CONSTANTS.h.value,
  hbar: PHYSICS_CONSTANTS.hbar.value,
  k_B: PHYSICS_CONSTANTS.k_B.value,
  N_A: PHYSICS_CONSTANTS.N_A.value,
  R: PHYSICS_CONSTANTS.R.value,
  q_e: PHYSICS_CONSTANTS.e.value,
  e_charge: PHYSICS_CONSTANTS.e.value,
  k_e: PHYSICS_CONSTANTS.k_e.value,
  epsilon_0: PHYSICS_CONSTANTS.epsilon_0.value,
  mu_0: PHYSICS_CONSTANTS.mu_0.value,
  m_e: PHYSICS_CONSTANTS.m_e.value,
  m_p: PHYSICS_CONSTANTS.m_p.value,
  sigma: PHYSICS_CONSTANTS.sigma.value,
});
