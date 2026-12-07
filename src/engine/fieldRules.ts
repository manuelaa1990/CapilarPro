import fieldRulesJson from '../data/fieldRules.json'
import type {
  CalculationDiagnostics,
  CalculationInput,
  CalculationWarning,
  CompressorApplication,
  DischargeStatus,
  RefrigerantId,
  SubcoolingStatus,
  SuperheatStatus,
} from '../types'
import {
  fluidLimits,
  saturationAtPressure,
  saturationAtTemperature,
  superheatedVaporState,
} from './properties'
import { getStandardConditions, standardNameForId } from './standards'
import { displacementToCubicCentimeters } from './units'

type Severity = CalculationWarning['severity']

interface SuperheatBand {
  /** Por debajo de este valor el aviso pasa a crítico. */
  criticalMinK: number
  minK: number
  targetK: number
  maxK: number
}

interface SubcoolingScenario {
  id: string
  label: string
  minK: number
  maxK: number
}

interface DiameterFloorTier {
  maxDisplacementCm3: number
  minDiameterMm: number
}

interface DischargePreset {
  infoC: number
  warningC: number
  criticalC: number
}

interface FieldRules {
  schemaVersion: number
  updatedAt: string
  status: string
  note: string
  superheat: {
    note: string
    activeProfile: string
    lowSeverity: Severity
    highSeverity: Severity
    profiles: Record<string, Record<CompressorApplication, SuperheatBand>>
  }
  subcooling: {
    note: string
    fieldMinK: number
    fieldMaxK: number
    lowSeverity: Severity
    severity: Severity
    scenarios: SubcoolingScenario[]
  }
  crossRegime: {
    note: string
    downOneStepSeverity: Severity
    downMultiStepSeverity: Severity
    upOneStepSeverity: Severity
    upMultiStepSeverity: Severity
    noteAboutPressureRatio: string
  }
  discharge: {
    note: string
    activePreset: string
    isentropicEfficiency: number
    suctionMotorHeatK: number
    presets: Record<string, DischargePreset>
  }
  massFlux: {
    note: string
    cautionKgM2s: number
    maxKgM2s: number
    cautionSeverity: Severity
    maxSeverity: Severity
  }
  diameterFloor: {
    note: string
    severity: Severity
    regimeFactor: Record<CompressorApplication, number>
    tiers: DiameterFloorTier[]
  }
}

export const fieldRules = fieldRulesJson as unknown as FieldRules

const regimeOrder: Record<CompressorApplication, number> = {
  LBP: 0,
  MBP: 1,
  CBP: 2,
  HBP: 3,
}

const regimeLabel: Record<CompressorApplication, string> = {
  LBP: 'baja temperatura (LBP)',
  MBP: 'media temperatura (MBP)',
  CBP: 'conservación (CBP)',
  HBP: 'alta temperatura (HBP)',
}

/**
 * Régimen real de operación a partir de la evaporación. La banda de SH debe
 * seguir el punto de trabajo, no solo la etiqueta de aplicación elegida.
 */
export const regimeForEvaporation = (
  evaporationC: number,
): CompressorApplication =>
  evaporationC <= -20
    ? 'LBP'
    : evaporationC <= -5
      ? 'MBP'
      : evaporationC <= 2
        ? 'CBP'
        : 'HBP'

const activeSuperheatBands = (): Record<CompressorApplication, SuperheatBand> => {
  const profiles = fieldRules.superheat.profiles
  return (
    profiles[fieldRules.superheat.activeProfile] ??
    Object.values(profiles)[0]
  )
}

const activeDischargePreset = (): DischargePreset => {
  const presets = fieldRules.discharge.presets
  return (
    presets[fieldRules.discharge.activePreset] ?? Object.values(presets)[0]
  )
}

export interface DischargeEstimate {
  temperatureC: number
  isentropicTemperatureC: number
  isentropicEfficiency: number
  /** Calor de motor aplicado a la succión antes de comprimir. */
  motorHeatK: number
  model: 'entropy' | 'polytropic'
}

export interface DischargeInputs {
  fluid: RefrigerantId
  suctionPressureKPa: number
  suctionTemperatureC: number
  dischargePressureKPa: number
  cpVapourKJkgK: number
  isentropicEfficiency: number
  /** Calor que el motor añade al gas antes de la compresión. */
  motorHeatK?: number
  /** 'auto' usa entropía real con caída a politrópica; 'polytropic' fuerza el modelo simple. */
  model?: 'auto' | 'polytropic'
}

const entropyAt = (
  fluid: RefrigerantId,
  pressureKPa: number,
  temperatureC: number,
): number | null => {
  try {
    return superheatedVaporState(fluid, pressureKPa, temperatureC).entropyKJKgK
  } catch {
    return null
  }
}

/**
 * Temperatura isentrópica de descarga invirtiendo la entropía de las tablas:
 * se busca la temperatura a la presión de descarga que conserva la entropía
 * de la succión. Si la tabla no alcanza, devuelve null.
 */
const isentropicDischargeByEntropy = ({
  fluid,
  suctionPressureKPa,
  suctionTemperatureC,
  dischargePressureKPa,
}: {
  fluid: RefrigerantId
  suctionPressureKPa: number
  suctionTemperatureC: number
  dischargePressureKPa: number
}): number | null => {
  const suctionEntropy = entropyAt(fluid, suctionPressureKPa, suctionTemperatureC)
  if (suctionEntropy === null) return null

  const dischargeSaturation = saturationAtPressure(fluid, dischargePressureKPa, 'dew')
  const low = dischargeSaturation.temperatureC + 0.05
  const high = dischargeSaturation.temperatureC + 159
  const highEntropy = entropyAt(fluid, dischargePressureKPa, high)
  if (highEntropy === null || highEntropy < suctionEntropy) return null

  let lower = low
  let upper = high
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const middle = (lower + upper) / 2
    const entropy = entropyAt(fluid, dischargePressureKPa, middle)
    if (entropy === null) return null
    if (entropy < suctionEntropy) lower = middle
    else upper = middle
    if (upper - lower < 0.01) break
  }
  return (lower + upper) / 2
}

/**
 * Estimación de la temperatura de descarga. Con `model: 'auto'` usa entropía
 * real de las tablas y suma el calor de motor a la succión; si la inversión
 * falla, cae a compresión politrópica con cp del vapor saturado. No sustituye
 * una medida en la línea de descarga.
 */
export const estimateDischargeTemperature = ({
  fluid,
  suctionPressureKPa,
  suctionTemperatureC,
  dischargePressureKPa,
  cpVapourKJkgK,
  isentropicEfficiency,
  motorHeatK = 0,
  model = 'auto',
}: DischargeInputs): DischargeEstimate | null => {
  if (
    !Number.isFinite(suctionPressureKPa) ||
    !Number.isFinite(dischargePressureKPa) ||
    suctionPressureKPa <= 0 ||
    dischargePressureKPa <= suctionPressureKPa ||
    !Number.isFinite(suctionTemperatureC) ||
    !Number.isFinite(motorHeatK)
  ) {
    return null
  }

  const efficiency = Math.min(0.95, Math.max(0.4, isentropicEfficiency))
  const suctionK = suctionTemperatureC + motorHeatK + 273.15

  if (model === 'auto') {
    const isentropicC = isentropicDischargeByEntropy({
      fluid,
      suctionPressureKPa,
      suctionTemperatureC: suctionTemperatureC + motorHeatK,
      dischargePressureKPa,
    })
    if (isentropicC !== null) {
      const isentropicK = isentropicC + 273.15
      const dischargeK = suctionK + (isentropicK - suctionK) / efficiency
      if (Number.isFinite(dischargeK)) {
        return {
          temperatureC: dischargeK - 273.15,
          isentropicTemperatureC: isentropicC,
          isentropicEfficiency: efficiency,
          motorHeatK,
          model: 'entropy',
        }
      }
    }
  }

  const gasConstant = 8.314462618 / fluidLimits(fluid).molarMass
  const cp = Math.max(cpVapourKJkgK, gasConstant * 1.05)
  if (!Number.isFinite(cp) || cp <= gasConstant) return null

  const k = cp / (cp - gasConstant)
  const exponent = (k - 1) / k
  const isentropicK =
    suctionK * Math.pow(dischargePressureKPa / suctionPressureKPa, exponent)
  const dischargeK = suctionK + (isentropicK - suctionK) / efficiency
  if (!Number.isFinite(dischargeK)) return null
  return {
    temperatureC: dischargeK - 273.15,
    isentropicTemperatureC: isentropicK - 273.15,
    isentropicEfficiency: efficiency,
    motorHeatK,
    model: 'polytropic',
  }
}

/**
 * Relación de presiones típica del régimen requerido, calculada con el
 * refrigerante real. Evita tablas fijas de RC por refrigerante: un RC alto en
 * LBP es normal, no una alarma por sí mismo.
 */
export const expectedPressureRatioFor = (
  input: CalculationInput,
  fluid: RefrigerantId,
): number | null => {
  const conditions = getStandardConditions(
    input.application,
    standardNameForId(input.standardId),
  )
  if (!conditions) return null
  try {
    const evaporation = saturationAtTemperature(fluid, conditions.tEvapRef, 'dew')
    const condensation = saturationAtTemperature(fluid, conditions.tCondRef, 'bubble')
    if (evaporation.pressureKPa <= 0 || condensation.pressureKPa <= 0) return null
    return condensation.pressureKPa / evaporation.pressureKPa
  } catch {
    return null
  }
}

const minimumDiameterFor = (displacementCm3: number): DiameterFloorTier | null => {
  for (const tier of fieldRules.diameterFloor.tiers) {
    if (displacementCm3 <= tier.maxDisplacementCm3) return tier
  }
  return fieldRules.diameterFloor.tiers.at(-1) ?? null
}

export interface FieldRuleContext {
  input: CalculationInput
  requiredRefrigerantId: RefrigerantId
  pressureRatio: number
  suctionTemperatureC: number
  suctionPressureKPa: number
  dischargePressureKPa: number
  evaporationTemperatureC: number
  cpVapourKJkgK: number
  massFluxKgM2s: number
  diameterMm: number
}

const superheatStatusFor = (
  superheatK: number,
  band: SuperheatBand | undefined,
): SuperheatStatus => {
  if (!Number.isFinite(superheatK) || !band) return 'ok'
  if (superheatK < band.criticalMinK) return 'critical-low'
  if (superheatK < band.minK) return 'low'
  if (superheatK > band.maxK) return 'high'
  return 'ok'
}

const subcoolingStatusFor = (subcoolingK: number): SubcoolingStatus => {
  if (subcoolingK < fieldRules.subcooling.fieldMinK) return 'low'
  if (subcoolingK > fieldRules.subcooling.fieldMaxK) return 'high'
  return 'ok'
}

const dischargeStatusFor = (
  temperatureC: number | null,
  preset: DischargePreset,
): DischargeStatus => {
  if (temperatureC === null) return 'unknown'
  if (temperatureC >= preset.criticalC) return 'critical'
  if (temperatureC >= preset.warningC) return 'warning'
  if (temperatureC >= preset.infoC) return 'elevated'
  return 'ok'
}

/**
 * Valores de operación que se muestran en la tarjeta: SH en la succión, SC de
 * diseño y temperatura de descarga estimada. Es el mismo cálculo que usan los
 * avisos, para que el número visible y su severidad nunca discrepen.
 */
export const fieldDiagnostics = (
  context: FieldRuleContext,
): CalculationDiagnostics => {
  const operatingRegime = regimeForEvaporation(context.evaporationTemperatureC)
  const band = activeSuperheatBands()[operatingRegime]
  const superheatK =
    context.suctionTemperatureC - context.evaporationTemperatureC
  const superheatStatus = superheatStatusFor(superheatK, band)

  const subcoolingK = context.input.targetSubcoolK
  const dischargePreset = activeDischargePreset()
  const discharge = estimateDischargeTemperature({
    fluid: context.requiredRefrigerantId,
    suctionPressureKPa: context.suctionPressureKPa,
    suctionTemperatureC: context.suctionTemperatureC,
    dischargePressureKPa: context.dischargePressureKPa,
    cpVapourKJkgK: context.cpVapourKJkgK,
    isentropicEfficiency: fieldRules.discharge.isentropicEfficiency,
    motorHeatK: fieldRules.discharge.suctionMotorHeatK,
    model: 'auto',
  })
  const dischargeTemperatureC = discharge?.temperatureC ?? null

  return {
    suctionTemperatureC: context.suctionTemperatureC,
    superheatK,
    operatingRegime,
    superheatTargetK: band?.targetK ?? 0,
    superheatMinK: band?.minK ?? 0,
    superheatMaxK: band?.maxK ?? 0,
    superheatCriticalMinK: band?.criticalMinK ?? 0,
    superheatStatus,
    subcoolingK,
    subcoolingMinK: fieldRules.subcooling.fieldMinK,
    subcoolingMaxK: fieldRules.subcooling.fieldMaxK,
    subcoolingStatus: subcoolingStatusFor(subcoolingK),
    dischargeTemperatureC,
    dischargeIsentropicTemperatureC:
      discharge?.isentropicTemperatureC ?? null,
    dischargeIsentropicEfficiency: discharge?.isentropicEfficiency ?? null,
    dischargeMotorHeatK: discharge?.motorHeatK ?? 0,
    dischargeModel: discharge?.model ?? null,
    dischargeStatus: dischargeStatusFor(dischargeTemperatureC, dischargePreset),
  }
}

/**
 * Avisos de campo: SH, SC, cruce de régimen, descarga, flujo másico y piso de
 * diámetro. Ninguno bloquea el cálculo; solo informan con distinta severidad.
 */
export const fieldRuleWarnings = (
  context: FieldRuleContext,
  diagnostics: CalculationDiagnostics = fieldDiagnostics(context),
): CalculationWarning[] => {
  const warnings: CalculationWarning[] = []
  const { input } = context
  const application = input.application
  const declared = input.declaredApplication ?? application
  const bands = activeSuperheatBands()
  const dischargePreset = activeDischargePreset()

  // 1. Recalentamiento en la succión
  const operatingRegime = diagnostics.operatingRegime
  const band = bands[operatingRegime]
  const superheatK = diagnostics.superheatK
  if (Number.isFinite(superheatK) && band) {
    if (diagnostics.superheatStatus === 'critical-low') {
      warnings.push({
        code: 'superheat-dangerously-low',
        severity: 'critical',
        title: 'Recalentamiento en la succión demasiado bajo',
        message: `SH ≈ ${superheatK.toFixed(1)} K frente a un mínimo crítico de ${band.criticalMinK} K para ${regimeLabel[operatingRegime]}. Hay riesgo de retorno de líquido, golpe de ariete y lavado de aceite.${input.slhxActivo ? ' El SLHX ya recalienta el gas; revisa la temperatura real en la succión.' : ''}`,
      })
    } else if (diagnostics.superheatStatus === 'low') {
      warnings.push({
        code: 'superheat-low',
        severity: fieldRules.superheat.lowSeverity,
        title: 'Recalentamiento en la succión bajo',
        message: `SH ≈ ${superheatK.toFixed(1)} K, por debajo del mínimo orientativo de ${band.minK} K para ${regimeLabel[operatingRegime]}. Con capilar no hay control de SH: vigila el pull-down y la carga alta.`,
      })
    } else if (diagnostics.superheatStatus === 'high') {
      warnings.push({
        code: 'superheat-high',
        severity: fieldRules.superheat.highSeverity,
        title: 'Recalentamiento en la succión alto',
        message: `SH ≈ ${superheatK.toFixed(1)} K, por encima de ${band.maxK} K para ${regimeLabel[operatingRegime]}. El motor se enfría peor y sube la temperatura de descarga.${input.slhxActivo ? ' El SLHX contribuye a este recalentamiento; es deliberado, pero conviene contabilizarlo.' : ''}`,
      })
    }
  }

  // 2. Subenfriamiento de diseño
  if (input.targetSubcoolK < fieldRules.subcooling.fieldMinK) {
    warnings.push({
      code: 'subcooling-low',
      severity: fieldRules.subcooling.lowSeverity,
      title: 'Subenfriamiento de diseño bajo',
      message: `SC de diseño ${input.targetSubcoolK.toFixed(1)} K. Por debajo de ${fieldRules.subcooling.fieldMinK} K puede haber gas flash en la entrada y capacidad inestable, sobre todo con capilar.`,
    })
  } else if (input.targetSubcoolK > fieldRules.subcooling.fieldMaxK) {
    const scenarios = fieldRules.subcooling.scenarios
      .map((scenario) => `${scenario.label.toLowerCase()} ${scenario.minK}–${scenario.maxK} K`)
      .join(', ')
    warnings.push({
      code: 'subcooling-high',
      severity: fieldRules.subcooling.severity,
      title: 'Subenfriamiento de diseño alto',
      message: `SC de diseño ${input.targetSubcoolK.toFixed(1)} K. En campo lo habitual es ${fieldRules.subcooling.fieldMaxK} K o menos (${scenarios}). El cálculo respeta el valor introducido; si viene de un ensayo, compáralo con las condiciones de la placa.`,
    })
  }

  // 3. Cruce de régimen + relación de presiones real vs esperada
  const step = regimeOrder[declared] - regimeOrder[application]
  if (step !== 0) {
    const absStep = Math.abs(step)
    const severity =
      step > 0
        ? absStep >= 2
          ? fieldRules.crossRegime.downMultiStepSeverity
          : fieldRules.crossRegime.downOneStepSeverity
        : absStep >= 2
          ? fieldRules.crossRegime.upMultiStepSeverity
          : fieldRules.crossRegime.upOneStepSeverity
    const expected = expectedPressureRatioFor(input, context.requiredRefrigerantId)
    const rcText = expected
      ? ` RC actual ${context.pressureRatio.toFixed(2)} frente a ${expected.toFixed(2)} típico del régimen requerido.`
      : ` RC actual ${context.pressureRatio.toFixed(2)}.`
    if (step > 0) {
      warnings.push({
        code: 'cross-regime-colder',
        severity,
        title: `Compresor de ${declared} usado en ${application}`,
        message: `El compresor está declarado para ${regimeLabel[declared]} y se pide ${regimeLabel[application]}. Al bajar de régimen el caudal másico y la densidad de succión caen: el motor se enfría peor, la descarga sube y la ηv real se aleja de la extrapolación.${rcText}`,
      })
    } else {
      warnings.push({
        code: 'cross-regime-warmer',
        severity,
        title: `Compresor de ${declared} usado en ${application}`,
        message: `El compresor está declarado para ${regimeLabel[declared]} y se pide ${regimeLabel[application]}. Al subir de régimen aumentan el caudal, la corriente del motor y la carga térmica sobre el aceite. Verifica el rango del fabricante y la protección térmica.${rcText}`,
      })
    }
  }

  // 4. Temperatura de descarga estimada
  const value = diagnostics.dischargeTemperatureC
  if (value !== null) {
    const method =
      diagnostics.dischargeModel === 'entropy'
        ? `entropía real + ${diagnostics.dischargeMotorHeatK} K de motor`
        : `politrópica con cp saturado${diagnostics.dischargeMotorHeatK > 0 ? ` + ${diagnostics.dischargeMotorHeatK} K de motor` : ''}`
    if (diagnostics.dischargeStatus === 'critical') {
      warnings.push({
        code: 'discharge-critical',
        severity: 'critical',
        title: 'Descarga estimada crítica',
        message: `Temperatura de descarga estimada ≈ ${value.toFixed(0)} °C (isentrópica ${diagnostics.dischargeIsentropicTemperatureC?.toFixed(0)} °C, η = ${diagnostics.dischargeIsentropicEfficiency?.toFixed(2)}, ${method}). Por encima de ${dischargePreset.criticalC} °C el aceite puede carbonizarse y las válvulas sufrir. La estimación tiene ±10 K: confirma con sonda en la descarga antes de operar.`,
      })
    } else if (diagnostics.dischargeStatus === 'warning') {
      warnings.push({
        code: 'discharge-high',
        severity: 'warning',
        title: 'Descarga estimada alta',
        message: `Temperatura de descarga estimada ≈ ${value.toFixed(0)} °C (${method}). Reduce el recalentamiento, mejora el retorno de gas o revisa el régimen del compresor; confirma con una medida en la línea de descarga.`,
      })
    } else if (diagnostics.dischargeStatus === 'elevated') {
      warnings.push({
        code: 'discharge-elevated',
        severity: 'info',
        title: 'Descarga estimada elevada',
        message: `Temperatura de descarga estimada ≈ ${value.toFixed(0)} °C (${method}). Es una estimación, no una medida.`,
      })
    }
  }

  // 5. Flujo másico por área del capilar
  if (context.massFluxKgM2s >= fieldRules.massFlux.maxKgM2s) {
    warnings.push({
      code: 'capillary-high-mass-flux',
      severity: fieldRules.massFlux.maxSeverity,
      title: 'Flujo másico del capilar muy alto',
      message: `G ≈ ${context.massFluxKgM2s.toFixed(0)} kg/(m²·s) con ${context.diameterMm.toFixed(3)} mm. Un tubo demasiado estrecho para el caudal del compresor eleva la velocidad, la pérdida de carga y el riesgo de flujo inestable. Sube de diámetro o divide en paralelo.`,
    })
  } else if (context.massFluxKgM2s >= fieldRules.massFlux.cautionKgM2s) {
    warnings.push({
      code: 'capillary-mass-flux-caution',
      severity: fieldRules.massFlux.cautionSeverity,
      title: 'Flujo másico del capilar elevado',
      message: `G ≈ ${context.massFluxKgM2s.toFixed(0)} kg/(m²·s). Está en la banda alta; verifica estabilidad y ruido antes de fijar la producción.`,
    })
  }

  // 6. Piso de diámetro por cilindrada, corregido por régimen
  const displacementCm3 = displacementToCubicCentimeters(
    input.displacement,
    input.displacementUnit,
  )
  const tier = minimumDiameterFor(displacementCm3)
  const regimeFactor = fieldRules.diameterFloor.regimeFactor[application] ?? 1
  if (tier) {
    const floorMm = tier.minDiameterMm * regimeFactor
    if (context.diameterMm < floorMm) {
      warnings.push({
        code: 'capillary-below-displacement-floor',
        severity: fieldRules.diameterFloor.severity,
        title: 'Capilar por debajo del piso para esta cilindrada',
        message: `Para ${displacementCm3.toFixed(1)} cm³/rev en ${application} se eligió ${context.diameterMm.toFixed(3)} mm, por debajo del piso orientativo de ${floorMm.toFixed(3)} mm. Un capilar fino en un compresor grande suele ahogar el evaporador y el enfriamiento del motor. Considera subir de diámetro o dos capilares en paralelo. Es una heurística sin validar en banco.`,
      })
    }
  }

  return warnings
}
