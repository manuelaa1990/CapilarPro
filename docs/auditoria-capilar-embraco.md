# Auditoría del capilar y contraste con Embraco 10.7.1

Fecha: 2026-12-06
Alcance: motor 1D de capilar, propiedades CoolProp, caudal másico, ranking de
diámetros y contraste con las tablas Embraco 10.7.1a–f.

## 1. Resumen ejecutivo

El motor (CoolProp + Churchill + bloqueo sónico declarado) no reproduce el
error grueso que motivó la auditoría: al diámetro de la tabla, la longitud
calculada queda entre **−62 % y +32 %** del valor Embraco, con un error
absoluto mediano de **36 %**. Ese orden de magnitud es compatible con una guía
de preselección, no con un valor de ensayo.

La causa principal de las diferencias **no es una única fórmula equivocada**,
sino la combinación de:

1. **Datos de la tabla**: las dimensiones Embraco son sugerencias para un rango
   de evaporación, suponen SLHX ≥ 0,9 m y 0 °C de subenfriamiento, y la
   capacidad impresa corresponde al punto de rating de la norma, no al punto
   medio del rango. Comparar con el punto medio mezcla dos condiciones.
2. **Modelo bifásico**: el equilibrio homogéneo (HEM) bloquea antes que el
   capilar real en los casos de alto flujo (R134a/R404A), porque no modela
   metaestabilidad ni deslizamiento. En los casos de bajo flujo (R600a/R290)
   la fricción homogénea sin multiplicador bifásico subestima la pérdida y
   alarga el tubo.
3. **Caudal másico**: el motor anclaba el caudal a la capacidad declarada
   (`ṁ = Q/Δh`) e ignoraba la ηv que extrapolaba. Ya corregido: el caudal se
   obtiene de `ṁ = ηv(PR) · V̇ · ρs` y la capacidad pasa a ser un resultado.
4. **Ranking**: un tubo no bloqueado de 7–16 m podía vencer a un tubo viable
   bloqueado. Ya corregido: la ventana de fabricación manda antes que el flag
   de bloqueo.

## 1.1 Correcciones de esta iteración

- **Caudal por ηv** (`src/engine/calculate.ts`): el punto requerido usa
  `ṁ = ηv · V̇ · ρs` tanto sin SLHX como dentro del bucle SLHX. La capacidad
  `Q0 = ṁ · Δh` es una consecuencia. Se exponen `etaVolumetricTargetRaw` y
  `targetEfficiencyClamped` y se emite el aviso `eta-target-clamped` cuando la
  extrapolación se recorta.
- **Opciones bifásicas** (`src/engine/capillary.ts`): fricción de
  Müller-Steinhagen–Heck, retardo de ebullición (`metastableQuality`) y flujo
  crítico con deslizamiento de Zivi. Quedan como opciones documentadas; el
  valor por defecto sigue siendo homogéneo + HEM (ver §4.1).
- **Modelo por defecto**: fricción homogénea y flujo crítico de equilibrio.
  El contraste Embraco no empeora (36 % de mediana) y las pruebas existentes
  se mantienen.

## 2. Fuente y método

Fuente: *Embraco — Capillary Tubes Size*, tablas 10.7.1a–f (páginas 76–79).
Se usaron las columnas ASHRAE y el punto de rating ASHRAE de cada aplicación:

- LBP: evaporación −23,3 °C.
- MBP: evaporación −6,7 °C.
- HBP: evaporación 7,2 °C.
- Condensación 54,4 °C.
- Retorno de gas 32,2 °C.
- Subenfriamiento 0 K (supuesto de tabla).
- Sin SLHX (la tabla supone SLHX ≥ 0,9 m; el modelo lo omite en este
  contraste).

Para cada fila se deriva el caudal másico del balance de energía en el punto de
tabla (`ṁ = Q / Δh`) y se evalúa `simulateCapillaryLength` en el diámetro
Embraco. No se fuerza el diámetro comercial: se contrasta la física.

Este caudal es deliberado y distinto del de producción: la tabla ya declara la
capacidad y el punto de rating, de modo que el contraste **aísla el modelo de
capilar** y no lo mezcla con la extrapolación de ηv. El motor de producción usa
`ṁ = ηv · V̇ · ρs`; aquí se usa el caudal implícito de la tabla para comparar la
misma magnitud que el fabricante publicó.

## 3. Resultados del contraste

| Caso (ASHRAE) | Q (W) | Evap. (°C) | m (g/s) | Δh (kJ/kg) | Embraco | Modelo | Error | Bloqueo |
|---|---:|---:|---:|---:|---|---:|---:|:---:|
| R600a LBP 60–80 | 70 | −23,3 | 0,25 | 278 | 0,66 × 4,00 | 4,86 | +21 % | Sí |
| R600a LBP 105–140 | 122,5 | −23,3 | 0,44 | 278 | 0,787 × 3,20 | 4,21 | +32 % | Sí |
| R600a HBP 275–350 | 312,5 | 7,2 | 1,14 | 273 | 0,914 × 2,40 | 1,53 | −36 % | No |
| R134a LBP 300–400 | 350 | −23,3 | 2,30 | 152 | 0,914 × 2,90 | 2,28 | −21 % | Sí |
| R134a LBP 500–680 | 590 | −23,3 | 3,88 | 152 | 1,067 × 3,00 | 1,84 | −39 % | Sí |
| R134a HBP 275–350 | 312,5 | 7,2 | 2,12 | 147 | 0,914 × 2,40 | 2,65 | +10 % | No |
| R134a HBP 570–750 | 660 | 7,2 | 4,48 | 147 | 1,067 × 2,70 | 1,38 | −49 % | Sí |
| R290 M/HBP 650–750 | 700 | −6,7 | 2,46 | 284 | 1,067 × 3,30 | 2,81 | −15 % | No |
| R290 M/HBP 1600–2000 | 1800 | −6,7 | 6,33 | 284 | 1,270 × 2,55 | 1,05 | −59 % | Sí |
| R404A LBP 500–650 | 575 | −23,3 | 4,93 | 117 | 0,914 × 2,70 | 1,03 | −62 % | Sí |
| R404A LBP 1050–1400 | 1225 | −23,3 | 10,50 | 117 | 1,400 × 3,50 | 2,10 | −40 % | Sí |

Lectura:

- La mediana de longitud Embraco de esta muestra es **2,9 m**; el objetivo de
  diseño del motor es **1,8 m**. El objetivo no invalida la física, pero sesga
  la selección hacia tubos más cortos y, en varios casos, hacia un diámetro
  menor.
- Los casos no bloqueados (R600a HBP, R134a HBP 275–350, R290 650–750) son los
  que mejor se acercan: −36 %, +10 % y −15 %.
- Los casos bloqueados son los que más se alejan: el HEM corta la longitud en
  el punto donde `v = c`, que en el modelo ocurre antes que en el capilar real.

El test permanente `src/engine/embracoCrossCheck.test.ts` fija estos criterios:

- longitud finita en las 11 filas;
- factor 0,35–1,5 respecto de Embraco;
- error absoluto mediano ≤ 40 %;
- bloqueo declarado en R134a/R404A de alta capacidad;
- tendencia cualitativa (más capacidad, menos longitud al mismo diámetro).

## 4. Diagnóstico: modelo frente a datos de entrada

### 4.1 Lo que sí es modelo

**Bloqueo sónico HEM.** El criterio `v > c` con
`c² = −v²/(dv/dP)` es autoconsistente, pero el HEM ignora el retardo de
ebullición (líquido metaestable) y el deslizamiento. En la práctica eso eleva
el flujo másico crítico real. Por eso R404A 0,914 mm se bloquea en el modelo a
714 kPa y 1,03 m, mientras que Embraco propone 2,70 m. No es un error de
unidades ni de signo: es una limitación física declarada del modelo.

**Fricción bifásica.** Churchill con rugosidad es una mejora frente al
multiplicador ad hoc anterior, pero sigue siendo una formulación homogénea. En
R600a/R290 de baja masa por unidad de área, la pérdida real es mayor y el
modelo devuelve tubos más largos (+21 %/+32 % en R600a LBP). Falta un
multiplicador bifásico validado o un modelo de dos fluidos.

**Caudal másico (corregido).** El motor anclaba la capacidad en el punto
requerido (`ṁ = Q_requerida / Δh`) e ignoraba la ηv extrapolada. Ahora usa
`ṁ = ηv · V̇ · ρs` y la capacidad es `Q0 = ṁ · Δh`. En el caso default el
caudal baja de ~8,8 g/s (ηv implícita ≈ 0,83) a ~5,05 g/s (ηv ≈ 0,478), la
capacidad del punto queda en ~747 W frente a los 1300 W de placa y el capilar
recomendado pasa de `1,372 × 1,39 m` a `1,219 × 2,22 m`. Es la diferencia entre
suponer una máquina más eficiente de lo que la placa permite y usar la ηv real.

### 4.1.1 Experimento bifásico (punto 2)

Se midieron 11 filas Embraco con todas las combinaciones de fricción
(homogénea / Müller-Steinhagen–Heck), flujo crítico (equilibrio / Zivi) y
retardo de ebullición (`metastableQuality` 0–0,10), a 0 K y 5 K de
subenfriamiento. Mediana del error absoluto y número de casos bloqueados:

| Fricción | Flujo crítico | meta | SC | Mediana | Bloqueados |
|---|---|---|---:|---:|---:|
| homogénea | equilibrio | 0 | 0 | **36 %** | 8/11 |
| homogénea | equilibrio | 0 | 5 | 23 % | 7/11 |
| homogénea | equilibrio | 0,06 | 0 | 28 % | 7/11 |
| M–H | equilibrio | 0,03 | 5 | 22 % | 7/11 |
| homogénea | Zivi | 0 | 0 | 38 % | 7/11 |
| M–H | Zivi | 0,03 | 5 | 22 % | 6/11 |

Lectura:

- **El subenfriamiento domina**: pasar de 0 a 5 K baja la mediana de 36 % a
  23 %. Esto no es un parámetro de ajuste, es la condición que las tablas
  suponen por el SLHX. Confirma que el contraste sin SLHX está sesgado.
- **La fricción M–H sola empeora** los casos bloqueados (acorta todavía más el
  tubo). Solo combinada con subenfriamiento y retardo de ebullición iguala la
  mediana del modelo homogéneo, y dispara R600a LBP a +110/+129 %.
- **Zivi consistente no arregla el bloqueo**: al usar el volumen de momento en
  el término de aceleración y en el criterio sónico, el caudal crítico sube
  poco y la mediana no mejora (38 %). La mejora aparente de una versión
  anterior (15 %, 0 bloqueos) era un artefacto de aplicar Zivi solo al criterio
  sónico y no al término de momentum; se descartó.
- **No hay un juego único de parámetros** que mejore las 11 filas. Ajustar
  `metastableQuality` contra Embraco sería calibración circular sin ensayo de
  banco.

Decisión: el modelo de producción se queda en **homogéneo + equilibrio HEM**.
Las tres opciones quedan implementadas y documentadas para análisis, pero no se
activan por defecto.

### 4.2 Lo que es dato de entrada

**Punto de rating frente a rango de evaporación.** La tabla imprime un rango de
evaporación y una capacidad ASHRAE. La capacidad está declarada en el punto de
rating de la norma; el rango indica dónde debe funcionar el capilar. Usar el
punto medio del rango con la capacidad de rating (como hacía la sonda anterior)
sobredimensiona el caudal en LBP y explica buena parte de los errores. Al usar
el punto de rating, el contraste mejora de forma sustancial.

**SLHX y subenfriamiento.** La tabla supone SLHX ≥ 0,9 m y 0 °C de
subenfriamiento. El contraste no modela el SLHX. Un SLHX real subenfría el
líquido y recalienta la succión; ambos efectos alargan el capilar y reducen el
caudal másico para la misma capacidad. Por eso el modelo sin SLHX tiende a
quedar corto, sobre todo en R134a/R404A.

**Capacidad y desplazamiento.** En el caso de campo R404A de 1900 BTU/h, la
capacidad normalizada a LBP es ~247 W, pero el tubo instalado (0,074" × 1,20 m)
implica un caudal muy superior. El propio test lo deja como `xfail`: antes de
atribuirlo al modelo hay que confirmar si 0,074" es diámetro exterior (ID
≈ 1,067 mm) y si la capacidad de placa corresponde a las condiciones de
ensayo. Este es un problema de datos, no de fórmula.

**Frecuencia y RPM.** El catálogo declara el compresor a 2900 rpm (50 Hz), pero
la entrada por defecto usa 60 Hz y el motor calcula 3600 rpm. Eso reduce la ηv
implícita y cambia el caudal. Es una inconsistencia de datos de entrada que
debe resolverse en la selección del compresor o en la UI.

## 5. Correcciones aplicadas

1. **Caudal por ηv (`src/engine/calculate.ts`)**: en el punto requerido
   `ṁ = ηv(PR) · V̇ · ρs`. La capacidad `Q0 = ṁ · Δh` es un resultado. El bucle
   SLHX usa la misma relación con la densidad de succión corregida.
2. **Trazabilidad de ηv recortada (`src/types/index.ts`,
   `src/engine/volumetricEfficiency.ts`)**: se exponen `etaVolumetricTargetRaw`
   y `targetEfficiencyClamped`; se emite `eta-target-clamped` cuando la
   extrapolación choca con `etaMin`/`etaMax`. El aviso `capacity-at-target`
   explica que la capacidad es consecuencia del punto y no una entrada.
3. **Opciones bifásicas (`src/engine/capillary.ts`)**: fricción de
   Müller-Steinhagen–Heck, retardo de ebullición y flujo crítico con
   deslizamiento de Zivi. Documentadas y desactivadas por defecto tras el
   experimento de §4.1.1.
4. **Ranking (`src/engine/grid.ts`)**: la ventana de longitud viable
   (0,35–4,5 m) se evalúa antes que el flag de bloqueo. Si todos salen de la
   ventana, gana el más cercano. Un tubo fuera de ventana ya no se etiqueta
   como `recommended`.
5. **Tests**: se actualizan los que codificaban `ṁ = Q/Δh`
   (`refrigerantChange.test.ts`, `App.test.tsx`) y se mantiene
   `embracoCrossCheck.test.ts` como regresión permanente de las 11 filas.
6. **Tests de ranking y SLHX**: cubren la prioridad de la ventana y verifican
   que el SLHX mantiene el diámetro comercial y alarga la longitud.

Efecto en el caso default:

| | Antes (capacidad anclada) | Ahora (ηv) |
|---|---:|---:|
| Caudal | 8,785 g/s | ~5,05 g/s |
| ηv objetivo | 0,832 (implícita) | 0,478 (extrapolada) |
| Capacidad del punto | 1300 W | ~747 W |
| Capilar | 1,372 mm × 1,39 m | 1,219 mm × 2,22 m |
| Bloqueo | Sí (pOut 395 kPa) | Sí (pOut 310 kPa) |

El capilar sigue bloqueando pero más cerca de la presión objetivo. La respuesta
es honesta: con la ηv real el compresor entrega menos capacidad en el punto
requerido, y el tubo viable es más largo. El aviso `capillary-choked` indica la
presión real de bloqueo.

## 5.1 ¿Hay que incluir el SLHX en el cálculo?

No de forma obligatoria. El motor trata el SLHX como un componente **opcional**
que solo debe activarse si el equipo físico lo incorpora. El modelo base asume
capilar adiabático y retorno de gas en el estado declarado.

Ahora bien, las tablas Embraco suponen un SLHX de al menos 0,9 m. Por eso:

- el contraste de §3 no lo modela y debe leerse como "modelo sin SLHX";
- el experimento de §4.1.1 muestra que un subenfriamiento de 5 K (proxy del
  SLHX) baja la mediana de 36 % a 23 %. No es que el SLHX "arregle" el modelo:
  es que la condición de la tabla incluye ese efecto;
- para reproducir la condición del fabricante hay que activar el SLHX o fijar
  un subenfriamiento equivalente, y declararlo.

Conclusión: **no es necesario involucrarlo en el cálculo general**, pero sí es
necesario declararlo al comparar con tablas que lo suponen. Actívalo cuando el
equipo real lo tenga; déjalo apagado cuando no.

## 6. Verificación

- `npm test`: **107/107** pruebas (se actualizaron las expectativas de caudal y
  de capacidad al modelo ηv y se añadió la cobertura del recorte de ηv).
- `npx tsc -b --pretty false`: sin errores.
- `npm run lint`: sin errores.
- Sondas temporales eliminadas.
- Se mantienen intactas la corrección de inversión diseño/requerida y la
  integración CBP.

## 7. Próximos pasos recomendados

1. **Validar el caudal ηv con banco**: medir capacidad y caudal reales en al
   menos dos puntos para confirmar que la extrapolación de ηv no se queda corta
   en LBP. Es la hipótesis con mayor impacto tras esta iteración.
2. **Modelo metaestable de nucleación**: el retardo de ebullición como resta de
   calidad es una aproximación. Un modelo de supercalentamiento de nucleación
   (presión de inicio de ebullición) es lo que puede reducir el bloqueo
   prematuro de forma defendible. Requiere ensayo para calibrar.
3. **SLHX en el contraste**: repetir la tabla Embraco con SLHX ≥ 0,9 m y
   subenfriamiento representativo; hoy solo se midió como sensibilidad.
4. **Diámetros comerciales**: alinear la lista con la serie métrica Embraco
   (0,78 / 0,91 / 1,06 / 1,20 / 1,27 / 1,40 / 1,63 mm) o documentar la
   equivalencia con la serie en pulgadas. Hoy 1,27 y 1,40 mm no existen en la
   lista y se sustituyen por 1,219/1,372.
5. **Datos de compresor**: resolver 50/60 Hz y RPM de catálogo; validar el
   caso de campo antes de tocar el modelo.
6. **Objetivo de longitud**: no cambiarlo a 2,9 m todavía. Es la mediana de la
   tabla; con la física actual el ranking seguiría eligiendo diámetros distintos
   según el caso.

## 8. Limitaciones declaradas

- Las tablas Embraco son preselecciones, no valores únicos.
- No se localizó la Tabla 5.5 con las condiciones exactas de ensayo; se usan
  54,4 °C de condensación y 32,2 °C de retorno.
- El modelo no es CFD ni modela metaestabilidad real, aceite, curvas de retorno
  ni la instalación completa.
- Las opciones bifásicas (M–H, Zivi, retardo de ebullición) no están validadas
  con ensayos y no se usan por defecto.
- La comparación es a diámetro de tabla; la elección comercial del motor puede
  caer en el diámetro vecino por la lista de medidas disponible.
