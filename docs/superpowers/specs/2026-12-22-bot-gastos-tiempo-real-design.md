# Bot de gastos en tiempo real — Diseño

Fecha: 2026-12-22
Repos que toca: `my-finance` (el bot) y `cuentas-claras-api` (el API)
Diseño hermano: `cuentas-claras-ui/docs/superpowers/specs/2026-12-21-presupuesto-pantallas-design.md`

---

## 1. Intención y por qué

El dueño tiene presupuestado lo que *declaró*: arriendo, seguros, impuestos, los
pagos de tarjeta. Lo que no tiene en ninguna parte es lo que va gastando durante
el mes, que es casi todo con tarjeta de crédito. Sus palabras:

> "actualmente no me doy cuenta si me pasé o no del presupuesto sino hasta los
> primeros días del mes cuando debo pagar todo lo del mes anterior, con el bot
> busco poder registrar los gastos de una manera más controlada y en tiempo
> real, para saber cuánto me queda del presupuesto y saber si puedo gastar más
> o no"

Y el criterio contra el que se juzga todo, de la conversación original:

> "Necesito llegar a fin de mes logrando pagar todo."

El módulo de presupuesto sabe lo que está comprometido. Lo que falta es lo que
se va consumiendo. **Este bot no existe para teclear menos: existe para que la
cifra de "cuánto me queda" sea verdad hoy y no a fin de mes.** Si lo único que
lograra es ahorrar tecleo, habría fracasado.

## 2. Objetivos

1. Registrar un gasto desde Telegram, en lenguaje natural, en el momento en que
   ocurre, y que quede donde el resto de la aplicación ya mira.
2. Contestar "¿puedo gastar más?" con la cifra que de verdad se mueve en cada
   caso: la caja del mes cuando se paga de la cuenta, y el consumo contra lo que
   históricamente se paga de esa tarjeta cuando se paga con tarjeta (§7.2).
3. Marcar pagado un gasto ya declarado ("ya pagué el arriendo").
4. Avisar, sin que se pregunte, cuando deja de alcanzar para pagar lo que falta
   del mes (§7.4).
5. Acumular el histórico de gasto suelto que hoy no existe — requisito para que
   algún día los topes por categoría se pongan con datos y no con intuición.

## 3. No-objetivos

- **Revivir el pipeline de SMS/transacciones.** Abandonado por razones vigentes:
  dependía de que el banco mandara el SMS y de tener el PC prendido.
- **Topes por categoría ("sobres").** Decisión del dueño: un solo número
  primero. Ver §6.
- **Conciliar contra el extracto.** El extracto real no entra al sistema. Cuando
  llega, el dueño paga y marca pagado con el monto real, y la realidad corrige
  sola la estimación.
- **Pantallas nuevas en el frontend.** Lo que el bot escribe aparece en las que
  ya existen.
- **Multiusuario.** Hay un usuario.

## 4. Anti-objetivos (qué haría que esto fracase aunque funcione)

1. **Que mienta sobre el mes.** Un gasto con tarjeta no baja la caja de este
   mes; sale en el extracto de dentro de uno o dos meses. Un bot que los mezcle
   deja gastar hasta hundir un mes futuro, y el daño es peor que no tener bot,
   porque viene firmado con una cifra.
2. **Fricción.** Si registrar cuesta tres mensajes, el dueño lo deja para el
   domingo y lo reconstruye de memoria — el problema del extracto, con tecleo.
3. **Un segundo libro de cuentas.** Si "qué gasté este mes" se contesta desde
   dos sitios, tarde o temprano discrepan. Esta semana costó un día descubrir
   que `creditCard` y `creditCardId` discrepaban en 184 filas.
4. **Ensuciar la lista de gastos.** 53 líneas con sentido hoy; una línea nueva
   por compra la vuelve ilegible en un mes.
5. **Un aviso que se aprenda a ignorar.** Ya pasó: los límites del pipeline
   viejo se pusieron "de prueba, inventados" y nunca se miraron. Y hay un
   agravante medido: el mes en curso **ya está en negativo** (§7.4).

## 5. Restricciones

- **El bot no puede autenticarse contra producción hoy**, y la rama que lo
  arregla **no se puede fusionar**. Ver §7.5; es prerrequisito de todo.
- Stack del bot, ya en su sitio: NestJS, `nestjs-telegraf`, SDK de Anthropic
  (`claude-sonnet-4-6` por `LLM_MODEL`), Redis para el historial
  (`conversation:v2:<userId>`, TTL 1h), cliente HTTP al API. Rama actual
  `feat/migrate-to-claude-sdk`.
- Presupuesto de la API de Anthropic: 100 USD/mes, sin usar.
- El API es solo migraciones (`synchronize: false`, `migrationsRun: true`).
- `ValidationPipe` global **sin `transform`**: los números van como número.
- La regla de caja usa el booleano `creditCard`, nunca `creditCardId`.
- Fechas con componentes locales, nunca cadenas ISO.
- Producción: lectura. Las escrituras se piden una por una.

### 5.1 Restricciones del esquema que condicionan el diseño (verificadas)

Estas no son preferencias, son hechos del código que ya está en producción:

- **Una fila por gasto y por mes.** `MonthsService.addExpenseById`
  (`months.service.ts:96`) responde 403 si ya existe una fila de ese `expenseId`
  en el mes.
- **Una tarjeta por fila.** `month_expense` tiene un solo `creditCard` y un solo
  `creditCardId`, y `UpdateMonthExpenseDTO` (`month-expense-update.dto.ts`)
  **solo acepta `amount`, `paid` y `creditCard`** — no `creditCardId`. La
  atribución de tarjeta vive en el `Expense`, no en la fila del mes.
- **El mes del extracto se calcula con el `dueDay` del gasto**, no con la fecha
  de la compra: `chargeDateFor(chargeMonth, candidate.dueDay)` →
  `paymentMonthForCharge(chargeDate, card.closingDay)`.
- **Los cargos declarados son un piso, no un sumando**:
  `amount: Math.max(baseline, sum(declared))` (`budget.service.ts:351`).
- **Al re-añadir una línea a un mes nuevo, `seedExpenseAmount` la siembra con
  `expense.amount`**, que es el total del mes anterior; el bot tiene que hacer
  PATCH del monto siempre.
- `POST /months/generate/:month` responde 403 si el mes ya existe.

## 6. Aproximaciones consideradas

**A — El bot escribe lo mismo que escribe el Dashboard (ELEGIDA).** Un gasto
registrado es una línea de gasto (`expense`) y su fila del mes
(`month_expense`), igual que cualquier otro.

- A favor: cero modelo nuevo, cero endpoints de escritura nuevos, y lo que
  escribe aparece de inmediato en el Dashboard, los acumulados y el presupuesto.
- En contra: la lista de gastos gana líneas, y hay que decidir cuándo reutilizar
  y cuándo crear.

**B — Un libro aparte de gastos sueltos.** Tabla nueva con detalle por compra, y
el presupuesto aprende a restarla.

- A favor: la lista declarada queda intacta; guarda detalle que la A pierde.
- En contra: tabla nueva, endpoints nuevos, y **dos fuentes para la misma
  pregunta** — el anti-objetivo 3.

**C — Reutilizar la tabla `transaction` (descartada).** Todo el costo de la B
—el presupuesto tampoco la lee— con una forma pensada para notificaciones
bancarias y el lastre de un pipeline abandonado.

**Elegida la A**, aprobada por el dueño el 2026-12-22.

> **Advertencia honesta sobre el argumento con el que se eligió.** La A se
> defendió diciendo "la cifra que se quiere ya está calculada y se mantiene
> sola". Eso resultó **falso para el caso mayoritario**: registrar un cargo de
> tarjeta no mueve ni el `freeAmount` del mes en curso (correcto: se paga
> después) ni el pago de la tarjeta en su mes de extracto (porque los cargos son
> un piso y el histórico de la tarjeta es mucho mayor). La A sigue siendo la
> elección correcta —escribe donde todo lo demás lee, sin segundo libro— pero la
> respuesta al dueño tuvo que rediseñarse: §7.2.

## 7. El diseño

### 7.1 Lo que el bot hace

1. **Registrar un gasto.** "Gasté 80 mil en el mercado con la VISA."
2. **Marcar pagado** un gasto ya declarado. "Ya pagué el arriendo."
3. **Contestar cómo va el mes**, y avisar cuando deja de alcanzar.

### 7.2 La respuesta a "¿puedo gastar más?"

**La cifra que se reporta es la que de verdad se mueve, y depende de de dónde
salga la plata.** Prometer dos cifras siempre llevaría a reportar ceros.

**Si sale de la cuenta**, la plata sale ahora:

```
Listo: Mercado $80.000 de la cuenta.
Te quedan $1.720.000 libres este mes.
```

**Si sale de una tarjeta**, la caja de este mes no cambia —y decirlo es parte de
la respuesta— y lo que se reporta es el **consumo contra lo que históricamente
se paga de esa tarjeta**:

```
Listo: Mercado $80.000 a la VISA BdO.
Tu caja de este mes no cambia: esto se paga en el extracto de enero o febrero,
según el corte.
Llevas $1.280.000 declarados en la VISA BdO, de los ~$4.300.000 que sueles pagar.
```

**El ejemplo usa a propósito una tarjeta de corte a mitad de mes.** La VISA BdO
cierra el 15, así que por §7.2a el bot **no** puede nombrar un mes exacto. Una
versión anterior de este documento decía "el extracto de febrero" aquí, lo que
contradecía §7.2a; si el compositor de respuestas copiara esa frase, el bot
prometería una precisión que el presupuesto no puede sostener. Para una tarjeta
de corte 31 la misma respuesta sí nombra el mes.

La cifra histórica es el `baseline` que el propio presupuesto ya calcula para esa
tarjeta (mediana de las últimas doce ocurrencias de la línea que la paga). El
consumo declarado es la suma de los cargos que el presupuesto le atribuye.

**Por qué no se cambió la regla del piso en el API para que los cargos nuevos
sumaran por encima del histórico:** no es solo costo. El histórico de esa
tarjeta **ya contiene** el mercado de todos los meses anteriores; sumarle los
cargos nuevos encima contaría el mismo mercado dos veces.

#### 7.2a Cuándo se nombra el mes del extracto y cuándo no

El mes del extracto se calcula con el `dueDay` de la línea (§5.1), así que una
línea mensual manda todas las compras del mes al mismo extracto. En vez de
partir las líneas por quincena —que multiplica la lista—, el bot es exacto solo
donde puede serlo:

- **Tarjetas que cierran el 31** (VISA Bancolombia, Bancolombia 3754): el mes
  calendario *es* el ciclo. El bot nombra el mes del extracto.
- **Tarjetas que cierran el 15** (VISA BdO, MASTER BdO): una compra del 5 y una
  del 20 caen en extractos distintos. El bot dice "en el extracto de febrero o
  marzo, según el corte" y **no inventa precisión**.

### 7.3 Qué pregunta y qué asume

**Pregunta solo lo que cambia las cifras**, y lo único que las cambia es de
dónde sale la plata, porque decide en qué mes sale:

- Una tarjeta → `creditCard = true`: sale en el extracto de dentro de uno o dos
  meses.
- La cuenta → `creditCard = false`: sale ahora y baja lo libre de este mes.

Se pregunta con **un teclado de botones**: las tarjetas reales y "de la cuenta".
Un toque, no escribir.

Todo lo demás se asume y se dice en la respuesta, para corregir solo si está
mal: la fecha (hoy), la línea a la que corresponde, y el tipo.

**El pago por transferencia no es un caso secundario: es la mitad del botón.**

### 7.4 El aviso

La regla original de este documento —"avisar cuando lo libre no alcance para lo
que falta pagar"— **estaba mal de aritmética**: `freeAmount` ya resta las filas
pagadas *y* las pendientes, así que esa frase es literalmente `freeAmount < 0`,
y restar lo pendiente otra vez lo contaría dos veces.

Peor: medido en producción el 2026-12-22, el mes en curso **ya está en negativo**
(ingresos 25.684.402, salida de caja 26.335.656, **libre −651.254**). Un aviso
atado a ese estado se dispararía en el primer mensaje y en todos los siguientes,
que es el anti-objetivo 5 el día uno.

**La regla, redefinida (§8.8, decisión mía):**

- Lo que se compara es la **posición de caja real**: lo efectivamente recibido
  (`month_income.received`) menos lo efectivamente pagado de caja
  (`month_expense.paid` con `creditCard = false`), contra lo que **todavía falta
  pagar** de caja. Eso es literalmente "llegar a fin de mes logrando pagar todo",
  y es distinto de `freeAmount`, que ignora quién ya cobró y quién ya pagó.
- **Se avisa en la transición, no en el estado.** El aviso sale cuando un
  registro cruza la línea: antes alcanzaba, ahora no. Mientras siga sin alcanzar,
  se repite **a lo sumo una vez al día**, no en cada mensaje.
- El estado de "el mes, como está planeado, no cierra" (`freeAmount < 0`) se
  dice **una vez** al detectarlo, no en cada registro, y aparece siempre que se
  pregunte explícitamente por el estado del mes.

### 7.5 Lo que hay que cambiar en el API

**Autenticación de servicio (prerrequisito). No es fusionar la rama.** La rama
`feat/agent-integration` **se bifurcó antes del módulo de presupuesto**, así que
fusionarla borraría el presupuesto que acaba de desplegarse. Lo que hay que
hacer es **volver a aplicar sobre `main`**:

- El cambio de `src/auth/jwt-auth.guard.ts` (~30 líneas) que acepta
  `x-service-key` + `x-user-id` y carga el usuario, más `service-auth.guard.ts`.
- **`GET /transactions/channels/resolve`**, que tampoco está en `main` y que el
  bot usa hoy (`finance-api.service.ts: resolveUserByChannel`) para saber qué
  `userId` corresponde a un chat de Telegram. Sin eso el bot no tiene qué poner
  en `x-user-id`.

**No** se portan los mensajes pendientes ni los endpoints internos de
transacciones: pertenecen al pipeline abandonado (§8.9, decisión mía). Eso deja
sin base el fallback `savePendingAndReply` del bot, que se retira con ellos.

**Se descartó** la alternativa de un `FINANCE_USER_ID` fijo en el entorno del
bot: es más pequeña, pero deja que cualquiera que escriba al bot actúe como el
dueño, porque desaparece la tabla que ata un chat a un usuario.

**Decide el dueño, no el constructor:** el cambio del guard es **código de
seguridad**. Quien tenga la clave de servicio puede actuar como cualquier
usuario poniendo `x-user-id`. Con un usuario es académico; con dos no. La
revisión se pide **sobre el cambio nuevo escrito contra `main`**, no sobre el
diff de la rama vieja.

**Marca de "esto es cuenta, no tarjeta".** `Ahorros Bancolombia` (id 4, Maestro,
cierre 30) está registrada en `credit_card`. Hoy es inerte —ningún gasto la
referencia, cero filas de mes la usan— pero si se ofreciera como botón y se
tocara, el presupuesto trataría la transferencia como un cargo con ciclo y la
mandaría al extracto de enero, cuando la plata ya salió. Se añade una columna
para distinguir cuenta de tarjeta y se expone en el endpoint de tarjetas (§8.1).
La fila se conserva: mapea los débitos del 3251 si alguna vez revive el
pipeline.

**Secuencia de despliegue:** esa columna lleva migración, así que el API se
despliega una vez con ella. No hay nada más de API en el camino crítico.

### 7.6 Las herramientas del agente

Las seis actuales se reemplazan (§8.2). Las tres de lectura
(`get_transactions_by_cards`, `get_category_summary`,
`get_transaction_categories`) leen la tabla `transaction`, que **nadie
mantiene**: contestarían con datos vacíos o viejos y el agente los daría por
buenos. `register_transaction` escribe donde ninguna pantalla mira.

Las nuevas, cinco:

| Herramienta | Qué hace |
|---|---|
| `register_expense` | Registra el gasto: monto, fecha, de dónde sale y a qué línea va. |
| `mark_expense_paid` | Marca pagada una fila del mes. |
| `budget_status` | Caja del mes, posición de caja real (§7.4) y consumo por tarjeta (§7.2). |
| `list_month_expenses` | Las filas del mes, para encontrar qué marcar pagado y qué falta. |
| `get_cards_and_accounts` | Tarjetas y cuentas, para armar los botones. |

### 7.7 Cómo vuelve la respuesta del botón

El teclado manda un `callback_query`, no texto. El manejador toma lo que diga el
botón y se lo pasa al agente **como si el dueño lo hubiera escrito** (§8.3). El
historial en Redis ya lleva el contexto, así que el agente continúa sin ninguna
máquina de estados nueva.

### 7.8 Si el mes no existe

El mes en curso puede no estar generado. Hoy generarlo es **un clic del dueño**
en el Dashboard, no algo automático. El bot lo genera antes de escribir (§8.4),
tolerando el 403 de "ya existe" como éxito.

### 7.9 Qué líneas de gasto existen

**Una línea por tipo y por medio de pago**: "Mercado VISA BdO", "Mercado
cuenta", "Restaurantes MASTER BdO". Lo impone el esquema (§5.1): no caben dos
filas del mismo gasto en un mes, y cada fila lleva una sola tarjeta, así que una
línea "Mercado" a secas no puede representar un mes en que se compró con dos
tarjetas.

Son del orden de cinco a ocho líneas nuevas, no cientos — y la cifra de consumo
por tarjeta de §7.2 **necesita** esa atribución para poder existir.

Dentro del mes, el bot **suma al monto de la fila** de esa línea: crece durante
el mes en vez de multiplicarse. Como `seedExpenseAmount` siembra la fila con
`expense.amount` al añadirla (§5.1), el bot hace PATCH del monto siempre.

**Las líneas nacen proyectables y mensuales** (§8.5). Si nacieran no
proyectables, la pantalla de año sobreestimaría lo libre, y el error **crecería
cuanto más se registra** — justo la pantalla que el dueño estrenó para no
llevarse sorpresas. El bot mantiene `expense.amount` al día con el total del
último mes; el estimador pasa a histórico (mediana) a partir de la tercera
ocurrencia y se corrige solo. **El primer mes de cada línea estará flojo**,
porque se construye con medio mes de datos: es el precio aceptado.

## 8. Mis llamadas (decisiones mías, no del dueño)

1. **La marca de cuenta se añade al API**, no se resuelve en el bot (§7.5).
2. **Se quitan del bot las herramientas que leen o escriben `transaction`**
   (§7.6).
3. **La respuesta del botón entra al agente como si fuera texto del dueño**
   (§7.7), en vez de una máquina de estados.
4. **El bot genera el mes si falta**, tolerando el 403 (§7.8).
5. **Las líneas nacen proyectables y mensuales**, con el monto mantenido al día
   (§7.9).
6. **El documento vive en el repo del bot.**
7. **Sin conciliación contra el extracto** (§3).
8. **El aviso compara la posición de caja real y se dispara en la transición**,
   no en el estado (§7.4). Es la corrección de una regla que estaba mal.
9. **No se portan los mensajes pendientes ni los endpoints internos** (§7.5), y
   con ellos se retira el fallback `savePendingAndReply` del bot.
10. **`budget_status` no carga el año entero.** `GET /api/budget/:year` son doce
    `getMonth` y más de mil consultas; en la ruta de cada mensaje es
    inaceptable. Se consultan solo los meses candidatos al extracto. La latencia
    se mide antes de darla por buena.

## 9. Lo que queda al constructor

- La redacción exacta del prompt del sistema y de las descripciones de las
  herramientas.
- El texto exacto de las respuestas, respetando qué cifra se reporta en cada
  caso (§7.2) y la regla de cuándo se nombra el mes del extracto (§7.2a).
- Cómo se busca la línea que corresponde (§7.9): por nombre, por tipo, o
  dejando que el modelo elija entre las que trae `list_month_expenses`.
- El manejo de errores del API y qué se le dice al dueño cuando no está.
- Las pruebas. Lo que más valor tiene son las reglas, no la conversación: que un
  gasto de cuenta nunca se registre con `creditCard = true`; que la cifra
  reportada sea la que corresponde al medio de pago (§7.2); que el mes del
  extracto solo se nombre para las tarjetas que cierran el 31 (§7.2a); y que el
  aviso se dispare en la transición y no en cada mensaje (§7.4).

## 10. Decisiones del dueño (2026-12-22)

1. **Entran los dos tipos de registro**: gastos nuevos y marcar pagados los
   declarados.
2. **Un solo número, no sobres por categoría.** Los topes se ponen después, con
   datos reales, si hacen falta.
3. **Que pregunte por la tarjeta**, con botones.
4. **Que avise sin que se le pregunte** cuando se esté pasando.
5. **Acepta el cambio de hábito**: registrar en el momento, o el mismo día. Es
   la única condición para que el sistema signifique algo.
6. Paga varias cosas **por transferencia desde la cuenta de ahorros**, así que
   "de la cuenta" es un camino de primera clase.

Y, tras la revisión del constructor, el 2026-12-22:

7. **Para un gasto con tarjeta, la cifra es el consumo contra el histórico de esa
   tarjeta** (§7.2), no el efecto sobre el extracto.
8. **Una línea por tipo y por medio de pago** (§7.9).
9. **El bot no promete un mes de extracto exacto cuando la tarjeta corta a mitad
   de mes** (§7.2a).
10. **El gasto suelto entra en la proyección del año** (§7.9).
