import { describe, expect, it } from 'vitest'
import { solutions } from '../data/catalog'
import { defaultInput } from '../store/schemas'
import type { RefrigerantId } from '../types'
import { calculate } from './calculate'
import { simulateCapillaryLength } from './capillary'
import {
  saturationAtTemperature,
  subcooledLiquidState,
  superheatedVaporState,
} from './properties'

/**
 * Verificación cruzada contra las tablas Embraco 10.7.1a-f.
 *
 * Las tablas son una guía de preselección: el texto de Embraco advierte que la
 * dimensión exacta se determina en banco y que las medidas suponen un SLHX de
 * al menos 0,9 m y 0 °C de subenfriamiento. Por eso el contraste se hace en el
 * diámetro de la tabla y no se exige que el diámetro comercial elegido por el
 * motor coincida exactamente.
 *
 * Condiciones de contraste: capacidad ASHRAE en su punto de rating (LBP
 * -23,3 °C, MBP -6,7 °C, HBP 7,2 °C), condensación 54,4 °C, retorno 32,2 °C y
 * 0 K de subenfriamiento. No se modela el SLHX, que en la tabla aporta
 * subenfriamiento adicional y alarga el capilar.
 *
 * El rango de evaporación impreso en la tabla indica dónde debe funcionar el
 * capilar, no el punto donde está declarada la capacidad. Usar el punto medio
 * del rango con la capacidad ASHRAE mezcla dos condiciones distintas y
 * desvía la comparación (era el error principal de la sonda anterior).
 */
interface EmbracoRow {
  id: string
  fluid: RefrigerantId
  capacityW: number
  evapC: number
  dRefMm: number
  lRefM: number
  evaporatingRange: string
}

const CONDENSING_C = 54.4
const RETURN_GAS_C = 32.2
const SUBCOOLING_K = 0

const ROWS: EmbracoRow[] = [
  { id: 'R600a LBP 60-80', fluid: 'R600a', capacityW: 70, evapC: -23.3, dRefMm: 0.66, lRefM: 4.0, evaporatingRange: '-30…-20 °C' },
  { id: 'R600a LBP 105-140', fluid: 'R600a', capacityW: 122.5, evapC: -23.3, dRefMm: 0.787, lRefM: 3.2, evaporatingRange: '-30…-20 °C' },
  { id: 'R600a HBP 275-350', fluid: 'R600a', capacityW: 312.5, evapC: 7.2, dRefMm: 0.914, lRefM: 2.4, evaporatingRange: '-5…+10 °C' },
  { id: 'R134a LBP 300-400', fluid: 'R134a', capacityW: 350, evapC: -23.3, dRefMm: 0.914, lRefM: 2.9, evaporatingRange: '-35…-20 °C' },
  { id: 'R134a LBP 500-680', fluid: 'R134a', capacityW: 590, evapC: -23.3, dRefMm: 1.067, lRefM: 3.0, evaporatingRange: '-35…-20 °C' },
  { id: 'R134a HBP 275-350', fluid: 'R134a', capacityW: 312.5, evapC: 7.2, dRefMm: 0.914, lRefM: 2.4, evaporatingRange: '-5…+10 °C' },
  { id: 'R134a HBP 570-750', fluid: 'R134a', capacityW: 660, evapC: 7.2, dRefMm: 1.067, lRefM: 2.7, evaporatingRange: '-5…+10 °C' },
  { id: 'R290 M/HBP 650-750', fluid: 'R290', capacityW: 700, evapC: -6.7, dRefMm: 1.067, lRefM: 3.3, evaporatingRange: '-20…-5 °C' },
  { id: 'R290 M/HBP 1600-2000', fluid: 'R290', capacityW: 1800, evapC: -6.7, dRefMm: 1.27, lRefM: 2.55, evaporatingRange: '-20…-5 °C' },
  { id: 'R404A LBP 500-650', fluid: 'R404A', capacityW: 575, evapC: -23.3, dRefMm: 0.914, lRefM: 2.7, evaporatingRange: '-40…-20 °C' },
  { id: 'R404A LBP 1050-1400', fluid: 'R404A', capacityW: 1225, evapC: -23.3, dRefMm: 1.4, lRefM: 3.5, evaporatingRange: '-40…-20 °C' },
]

interface ModelRow extends EmbracoRow {
  modelLengthM: number
  choked: boolean
  outletPressureKPa: number
  errorPct: number
}

const evaluateRow = (row: EmbracoRow): ModelRow => {
  const evaporating = saturationAtTemperature(row.fluid, row.evapC, 'dew')
  const condensing = saturationAtTemperature(
    row.fluid,
    CONDENSING_C,
    'bubble',
  )
  const suction = superheatedVaporState(
    row.fluid,
    evaporating.pressureKPa,
    RETURN_GAS_C,
  )
  const liquid = subcooledLiquidState(
    row.fluid,
    condensing.pressureKPa,
    CONDENSING_C - SUBCOOLING_K,
  )
  const enthalpyDifferenceKJkg =
    suction.enthalpyKJkg - liquid.enthalpyKJkg
  const massFlowKgS =
    row.capacityW / (enthalpyDifferenceKJkg * 1000)
  const simulation = simulateCapillaryLength(row.dRefMm, {
    fluid: row.fluid,
    pressureInKPa: condensing.pressureKPa,
    pressureOutKPa: evaporating.pressureKPa,
    subcoolK: SUBCOOLING_K,
    massFlowKgS,
  })
  if (!simulation) {
    throw new Error(`El modelo no resolvió ${row.id}`)
  }
  return {
    ...row,
    modelLengthM: simulation.lengthM,
    choked: simulation.choked,
    outletPressureKPa: simulation.outletPressureKPa,
    errorPct: ((simulation.lengthM - row.lRefM) / row.lRefM) * 100,
  }
}

const results = ROWS.map(evaluateRow)

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle]
}

describe('verificación cruzada con Embraco 10.7.1', () => {
  it('resuelve las once filas de referencia con longitud finita', () => {
    expect(results).toHaveLength(ROWS.length)
    for (const result of results) {
      expect(Number.isFinite(result.modelLengthM)).toBe(true)
      expect(result.modelLengthM).toBeGreaterThan(0)
      expect(result.outletPressureKPa).toBeGreaterThan(0)
    }
  })

  it('mantiene la longitud en un factor 0,35…1,5 del valor Embraco', () => {
    for (const result of results) {
      const ratio = result.modelLengthM / result.lRefM
      expect(
        ratio,
        `${result.id}: ${result.modelLengthM.toFixed(2)} m vs ${result.lRefM} m`,
      ).toBeGreaterThanOrEqual(0.35)
      expect(ratio).toBeLessThanOrEqual(1.5)
    }
  })

  it('declara un error absoluto mediano dentro del 40 %', () => {
    const medianError = median(results.map((result) => Math.abs(result.errorPct)))
    expect(medianError).toBeLessThanOrEqual(40)
  })

  it('marca el bloqueo sónico en los casos de alto flujo másico', () => {
    const choked = new Set(
      results.filter((result) => result.choked).map((result) => result.id),
    )
    // El modelo homogéneo de equilibrio bloquea antes que el capilar real en
    // R134a/R404A de alta capacidad: es una limitación conocida, no un fallo
    // silencioso. El aviso de la interfaz explica que la longitud es la del
    // punto de bloqueo.
    expect(choked.has('R134a LBP 500-680')).toBe(true)
    expect(choked.has('R404A LBP 500-650')).toBe(true)
    expect(choked.has('R404A LBP 1050-1400')).toBe(true)
  })

  it('conserva la tendencia: más capacidad exige menos longitud al mismo diámetro', () => {
    const r600a = results.filter((result) => result.id.startsWith('R600a LBP'))
    const r134a = results.filter((result) => result.id.startsWith('R134a LBP'))
    expect(r600a[0].modelLengthM).toBeGreaterThan(r600a[1].modelLengthM)
    expect(r134a[0].modelLengthM).toBeGreaterThan(r134a[1].modelLengthM)
  })

  it('cubre los diámetros métricos Embraco con la lista comercial', () => {
    const commercial = solutions.capillaryIdsMm
    for (const metric of [0.78, 0.91, 1.06, 1.2]) {
      const nearest = commercial.reduce((best, value) =>
        Math.abs(value - metric) < Math.abs(best - metric) ? value : best,
      )
      expect(Math.abs(nearest - metric)).toBeLessThan(0.02)
    }
  })

  it('no recomienda un capilar fuera de la ventana práctica si hay alternativa', () => {
    const result = calculate(defaultInput())
    expect(result.capillary.lengthM).toBeLessThanOrEqual(4.5)
  })
})
