import { describe, expect, it } from 'vitest'
import { defaultInput } from '../store/schemas'
import type { CalculationInput } from '../types'
import { calculate } from './calculate'
import {
  estimateDischargeTemperature,
  expectedPressureRatioFor,
  fieldDiagnostics,
  fieldRuleWarnings,
  type FieldRuleContext,
} from './fieldRules'

const calculateWith = (patch: Partial<CalculationInput> = {}) =>
  calculate(
    { ...defaultInput(), ...patch },
    { now: new Date('2026-12-07T12:00:00.000Z') },
  )

const codes = (input: Partial<CalculationInput> = {}) =>
  calculateWith(input).warnings.map((warning) => warning.code)

const contextFor = (patch: Partial<FieldRuleContext> = {}): FieldRuleContext => ({
  input: defaultInput(),
  requiredRefrigerantId: 'R134a',
  pressureRatio: 4.5,
  suctionTemperatureC: 5,
  suctionPressureKPa: 243,
  dischargePressureKPa: 1160,
  evaporationTemperatureC: -5,
  cpVapourKJkgK: 0.6,
  massFluxKgM2s: 3000,
  diameterMm: 1.219,
  ...patch,
})

describe('temperatura de descarga estimada', () => {
  it('sube al bajar de régimen con el mismo refrigerante', () => {
    const warm = estimateDischargeTemperature({
      fluid: 'R134a',
      suctionPressureKPa: 377,
      suctionTemperatureC: 17.2,
      dischargePressureKPa: 1470,
      cpVapourKJkgK: 0.62,
      isentropicEfficiency: 0.7,
    })
    const cold = estimateDischargeTemperature({
      fluid: 'R134a',
      suctionPressureKPa: 115,
      suctionTemperatureC: -13.3,
      dischargePressureKPa: 1470,
      cpVapourKJkgK: 0.6,
      isentropicEfficiency: 0.7,
    })
    expect(warm).not.toBeNull()
    expect(cold).not.toBeNull()
    expect(cold!.temperatureC).toBeGreaterThan(warm!.temperatureC)
    expect(cold!.temperatureC).toBeGreaterThan(110)
  })

  it('devuelve null si la descarga no supera la succión', () => {
    expect(
      estimateDischargeTemperature({
        fluid: 'R134a',
        suctionPressureKPa: 1000,
        suctionTemperatureC: 20,
        dischargePressureKPa: 1000,
        cpVapourKJkgK: 0.6,
        isentropicEfficiency: 0.7,
      }),
    ).toBeNull()
  })

  it('compara politrópica simple con entropía + calor de motor', () => {
    const base = {
      fluid: 'R22' as const,
      suctionPressureKPa: 215.6369,
      suctionTemperatureC: -13.3,
      dischargePressureKPa: 1729.211,
      cpVapourKJkgK: 0.654649,
      isentropicEfficiency: 0.7,
    }
    const simple = estimateDischargeTemperature({ ...base, model: 'polytropic' })
    const improved = estimateDischargeTemperature({
      ...base,
      model: 'auto',
      motorHeatK: 10,
    })
    expect(simple?.model).toBe('polytropic')
    expect(improved?.model).toBe('entropy')
    expect(improved!.temperatureC).toBeGreaterThan(simple!.temperatureC)
    expect(improved!.motorHeatK).toBe(10)
  })
})

describe('relación de presiones esperada', () => {
  it('se calcula con el refrigerante y el régimen, no con una tabla fija', () => {
    const input = defaultInput()
    const lbp = expectedPressureRatioFor({ ...input, application: 'LBP' }, 'R134a')
    const hbp = expectedPressureRatioFor({ ...input, application: 'HBP' }, 'R134a')
    expect(lbp).not.toBeNull()
    expect(hbp).not.toBeNull()
    expect(lbp!).toBeGreaterThan(hbp!)
    expect(lbp!).toBeGreaterThan(10)
  })
})

describe('avisos de campo', () => {
  it('marca recalentamiento bajo en la succión', () => {
    const input = defaultInput()
    const result = calculateWith({
      targetReturnGasTempC: input.targetEvapC + 2,
    })
    expect(result.warnings.map((warning) => warning.code)).toContain(
      'superheat-low',
    )
  })

  it('marca recalentamiento peligrosamente bajo en LBP', () => {
    const result = calculateWith({
      application: 'LBP',
      declaredApplication: 'LBP',
      targetEvapC: -23.3,
      targetCondC: 45,
      targetReturnGasTempC: -23.3,
    })
    const warning = result.warnings.find(
      (item) => item.code === 'superheat-dangerously-low',
    )
    expect(warning?.severity).toBe('critical')
  })

  it('marca el subenfriamiento de diseño por encima de 10 K', () => {
    expect(codes({ targetSubcoolK: 14 })).toContain('subcooling-high')
    expect(codes({ targetSubcoolK: 5 })).not.toContain('subcooling-high')
  })

  it('marca el subenfriamiento de diseño por debajo de 1 K', () => {
    expect(codes({ targetSubcoolK: 0 })).toContain('subcooling-low')
    expect(codes({ targetSubcoolK: 5 })).not.toContain('subcooling-low')
  })

  it('avisa al usar un compresor HBP en LBP con R22 y descarga crítica', () => {
    const result = calculateWith({
      refrigerantId: 'R22',
      requiredRefrigerantId: 'R22',
      application: 'LBP',
      declaredApplication: 'HBP',
      targetEvapC: -23.3,
      targetCondC: 45,
      targetReturnGasTempC: -13.3,
      targetSubcoolK: 5,
    })
    const warnings = result.warnings
    expect(warnings.map((warning) => warning.code)).toContain(
      'cross-regime-colder',
    )
    expect(
      warnings.find((warning) => warning.code === 'cross-regime-colder')
        ?.severity,
    ).toBe('critical')
    expect(warnings.map((warning) => warning.code)).toContain(
      'discharge-critical',
    )
  })

  it('marca descarga alta (no crítica) en un cruce menos severo', () => {
    const result = calculateWith({
      refrigerantId: 'R407C',
      requiredRefrigerantId: 'R407C',
      application: 'LBP',
      declaredApplication: 'HBP',
      targetEvapC: -23.3,
      targetCondC: 45,
      targetReturnGasTempC: -13.3,
      targetSubcoolK: 5,
    })
    const warning = result.warnings.find(
      (item) => item.code === 'discharge-high',
    )
    expect(warning?.severity).toBe('warning')
  })

  it('marca descarga crítica con condensación alta en el mismo cruce', () => {
    const result = calculateWith({
      refrigerantId: 'R22',
      requiredRefrigerantId: 'R22',
      application: 'LBP',
      declaredApplication: 'HBP',
      targetEvapC: -23.3,
      targetCondC: 54.4,
      targetReturnGasTempC: -13.3,
      targetSubcoolK: 5,
    })
    expect(result.warnings.map((warning) => warning.code)).toContain(
      'discharge-critical',
    )
  })

  it('avisa al subir de régimen por sobrecarga del motor', () => {
    expect(
      codes({ application: 'HBP', declaredApplication: 'LBP' }),
    ).toContain('cross-regime-warmer')
  })

  it('gradúa la severidad del cruce según la dirección', () => {
    const severityOf = (patch: Partial<CalculationInput>) => {
      const warning = calculateWith(patch).warnings.find(
        (item) =>
          item.code === 'cross-regime-colder' ||
          item.code === 'cross-regime-warmer',
      )
      return warning?.severity
    }

    expect(
      severityOf({
        application: 'LBP',
        declaredApplication: 'MBP',
        targetEvapC: -23.3,
        targetCondC: 45,
        targetReturnGasTempC: -13.3,
      }),
    ).toBe('warning')

    expect(
      severityOf({
        application: 'MBP',
        declaredApplication: 'LBP',
        targetEvapC: -6.7,
        targetCondC: 45,
        targetReturnGasTempC: 3.3,
      }),
    ).toBe('info')

    expect(
      severityOf({
        application: 'HBP',
        declaredApplication: 'LBP',
        targetEvapC: 7.2,
        targetCondC: 45,
        targetReturnGasTempC: 17.2,
      }),
    ).toBe('warning')
  })

  it('aplica el factor de régimen al piso de diámetro en LBP', () => {
    const lbpInput = { ...defaultInput(), application: 'LBP' as const }
    const passes = fieldRuleWarnings(
      contextFor({ input: lbpInput, diameterMm: 0.914 }),
    ).find((item) => item.code === 'capillary-below-displacement-floor')
    expect(passes).toBeUndefined()

    const warns = fieldRuleWarnings(
      contextFor({ input: lbpInput, diameterMm: 0.787 }),
    ).find((item) => item.code === 'capillary-below-displacement-floor')
    expect(warns?.message).toContain('0.907')
  })

  it('aplica el piso de diámetro por cilindrada', () => {
    const warning = fieldRuleWarnings(
      contextFor({ diameterMm: 0.914 }),
    ).find((item) => item.code === 'capillary-below-displacement-floor')
    expect(warning?.severity).toBe('warning')
    expect(warning?.message).toContain('1.067')
  })

  it('no aplica el piso cuando el diámetro lo supera', () => {
    expect(
      fieldRuleWarnings(contextFor({ diameterMm: 1.219 })).map(
        (item) => item.code,
      ),
    ).not.toContain('capillary-below-displacement-floor')
  })

  it('avisa por flujo másico alto en el capilar', () => {
    expect(
      fieldRuleWarnings(contextFor({ massFluxKgM2s: 6500 })).map(
        (item) => item.code,
      ),
    ).toContain('capillary-high-mass-flux')
  })

  it('no marca flujo másico alto en la banda normal', () => {
    expect(
      fieldRuleWarnings(contextFor({ massFluxKgM2s: 3800 })).map(
        (item) => item.code,
      ),
    ).not.toContain('capillary-high-mass-flux')
  })
})

describe('diagnóstico de operación de la tarjeta', () => {
  it('expone SH, SC y descarga con el mismo criterio que los avisos', () => {
    const result = calculateWith({
      refrigerantId: 'R22',
      requiredRefrigerantId: 'R22',
      application: 'LBP',
      declaredApplication: 'HBP',
      targetEvapC: -23.3,
      targetCondC: 45,
      targetReturnGasTempC: -13.3,
      targetSubcoolK: 5,
    })
    const diagnostics = result.diagnostics
    expect(diagnostics.operatingRegime).toBe('LBP')
    expect(diagnostics.superheatK).toBeCloseTo(10, 5)
    expect(diagnostics.superheatStatus).toBe('ok')
    expect(diagnostics.subcoolingStatus).toBe('ok')
    expect(diagnostics.dischargeStatus).toBe('critical')
    expect(diagnostics.dischargeModel).toBe('entropy')
    expect(diagnostics.dischargeTemperatureC).toBeGreaterThan(140)
    expect(
      result.warnings.find((warning) => warning.code === 'discharge-critical')
        ?.severity,
    ).toBe('critical')
  })

  it('marca SH bajo y SC bajo para mostrarlos en la tarjeta', () => {
    const input = defaultInput()
    const result = calculateWith({
      targetReturnGasTempC: input.targetEvapC + 2,
      targetSubcoolK: 0,
    })
    expect(result.diagnostics.superheatStatus).toBe('low')
    expect(result.diagnostics.superheatMinK).toBeGreaterThan(2)
    expect(result.diagnostics.subcoolingStatus).toBe('low')
  })

  it('marca SH alto por encima de la banda del régimen', () => {
    const diagnostics = fieldDiagnostics(
      contextFor({ suctionTemperatureC: 8, evaporationTemperatureC: -5 }),
    )
    expect(diagnostics.operatingRegime).toBe('MBP')
    expect(diagnostics.superheatStatus).toBe('high')
    expect(diagnostics.superheatMaxK).toBe(10)
  })

  it('deja la descarga en unknown si no se puede estimar', () => {
    const diagnostics = fieldDiagnostics(
      contextFor({ dischargePressureKPa: 200, suctionPressureKPa: 243 }),
    )
    expect(diagnostics.dischargeTemperatureC).toBeNull()
    expect(diagnostics.dischargeStatus).toBe('unknown')
  })
})
