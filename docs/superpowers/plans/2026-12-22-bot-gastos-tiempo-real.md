# Bot de gastos en tiempo real — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el dueño registre un gasto por Telegram en el momento en que ocurre y reciba, en la misma respuesta, la cifra que de verdad cambió.

**Architecture:** El bot escribe `expense` + `month_expense` por los endpoints que ya existen (aproximación A del diseño); no hay modelo nuevo ni endpoint de escritura nuevo. El trabajo del API es solo autenticación de servicio y una marca de "cuenta, no tarjeta". Toda la aritmética del bot vive en funciones puras testeables, separadas del agente y de Telegram.

**Tech Stack:** NestJS 11 + TypeORM + MariaDB (API); NestJS + nestjs-telegraf + `@anthropic-ai/sdk` + Redis (bot). Jest en los dos.

**Spec:** `docs/superpowers/specs/2026-12-22-bot-gastos-tiempo-real-design.md` (en este repo, `my-finance`)

## Repos y ramas

Dos repos, dos worktrees. Las tareas 1-3 son prerrequisito de las 5-8; la 4 no depende de nada.

| Tareas | Repo | Rama base | Rama |
|---|---|---|---|
| 1-3 | `~/dev/cuentas-claras-api` | **`main`** (NO `feat/agent-integration`) | `feat/bot-api-prereqs` |
| 4-8 | `~/dev/my-finance` | `feat/migrate-to-claude-sdk` | `feat/bot-gastos-tiempo-real` |

**`feat/agent-integration` no se fusiona ni se usa como base: se bifurcó antes del módulo de presupuesto y fusionarla borraría el presupuesto desplegado.** Es fuente de referencia para leer, nada más.

## Global Constraints

- El booleano `MonthExpense.creditCard` es la bandera de la regla de caja. **Nunca** `creditCardId`: en producción 184 de 185 filas marcadas como cargo tienen `creditCardId` nulo.
- `ValidationPipe` global **sin `transform`**: los números viajan como número, no como cadena.
- Fechas con componentes locales, nunca cadenas ISO (`new Date(y, m-1, d)`, nunca `'2026-12-22T00:00:00Z'`).
- El API es solo migraciones: `synchronize: false`, `migrationsRun: true`.
- Prefijo del API: `/api`.
- Una fila por gasto y por mes: `POST /months/:month/addExpense/:expense` responde **403** si ya existe.
- `UpdateMonthExpenseDTO` acepta **solo** `amount`, `paid`, `creditCard`.
- `POST /months/generate/:month` responde **403** si el mes ya existe.
- `seedExpenseAmount` siembra la fila nueva con `expense.amount` (el total del mes anterior): el monto se fija siempre con PATCH.
- Producción es **solo lectura**. Nada en este plan escribe en producción.

## Review Focus

Cinco cosas que el diseño implica, que ninguna prueba de tarea ejercita por sí sola, y que le morderían al dueño. Cada una tiene abajo su prueba, en la tarea que posee el código.

1. **Un monto mal entendido por el modelo** ("80 mil" → `80`). El dueño tiene que poder verlo: la confirmación siempre dice el monto que se escribió. → Tarea 8.
2. **Dos registros del mismo tipo el mismo día.** El segundo suma a la fila del mes; no crea una línea nueva ni se cae con el 403. → Tarea 5.
3. **El mes del extracto cae en el año siguiente** (una compra de diciembre con tarjeta). `budget_status` consulta el año correcto, no dice "un extracto posterior". → Tarea 4.
4. **El botón tocado es la cuenta de ahorros** (fila 4 de `credit_card`). Se registra como caja (`creditCard = false`, sin `creditCardId`), jamás como cargo con ciclo. → Tarea 6.
5. **El API responde 401 o no responde.** El bot lo dice en claro y no da por registrado lo que no se escribió. → Tarea 6.

---

## Estructura de archivos

**API** (`~/dev/cuentas-claras-api`, rama `feat/bot-api-prereqs`)

| Archivo | Responsabilidad |
|---|---|
| `src/auth/service-auth.guard.ts` (crear) | Valida `x-service-key` para rutas sin usuario |
| `src/auth/jwt-auth.guard.ts` (modificar) | Añade el camino de servicio: clave válida + `x-user-id` → carga el usuario |
| `src/transactions/transactions.controller.ts` (modificar) | Ruta `GET /channels/resolve` |
| `src/transactions/transactions.service.ts` (modificar) | `resolveUserByChannel` |
| `src/database/entities/credit-card.entity.ts` (modificar) | Columna `isAccount` |
| `src/database/migrations/<ts>-AddIsAccountToCreditCard.ts` (crear) | La migración |
| `src/transactions/dto/credit-card.dto.ts` (modificar) | `isAccount` opcional en crear y actualizar |

**Bot** (`~/dev/my-finance`, rama `feat/bot-gastos-tiempo-real`)

| Archivo | Responsabilidad |
|---|---|
| `src/budget-figures/budget-figures.ts` (crear) | **Toda** la aritmética, en funciones puras |
| `src/budget-figures/budget-figures.spec.ts` (crear) | Sus pruebas |
| `src/budget-figures/budget-figures.types.ts` (crear) | Las formas que devuelve el API, copiadas del DTO del API |
| `src/finance-api/finance-api.service.ts` (modificar) | Métodos nuevos; se van los de `transaction` y los de mensajes pendientes |
| `src/agent/agent.tools.ts` (reescribir) | Las cinco herramientas nuevas |
| `src/agent/agent.service.ts` (modificar) | `executeTool`, el prompt del sistema y el armado de la respuesta |
| `src/agent/expense-writer.ts` (crear) | La secuencia de escritura (generar mes, crear o reusar línea, PATCH del monto) |
| `src/agent/expense-writer.spec.ts` (crear) | Sus pruebas |
| `src/channels/telegram/telegram.update.ts` (modificar) | Teclado de botones y `callback_query` |

---

### Task 1: Autenticación de servicio en el API

**⚠️ Código de seguridad. El dueño revisa este diff antes de que se despliegue.** La clave de servicio permite actuar como cualquier usuario poniendo `x-user-id`; con un usuario es académico, con dos no. No se amplía el alcance del guard más allá de lo que esta tarea describe.

**Files:**
- Create: `src/auth/service-auth.guard.ts`
- Modify: `src/auth/jwt-auth.guard.ts`
- Modify: `src/auth/auth.module.ts` (exportar `ServiceAuthGuard`; `TypeOrmModule.forFeature([User])` si el módulo aún no lo tiene)
- Test: `src/auth/jwt-auth.guard.spec.ts`, `src/auth/service-auth.guard.spec.ts`

**Interfaces:**
- Consumes: `IS_PUBLIC_KEY` de `src/auth/public.decorator.ts`; la entidad `User`.
- Produces: `ServiceAuthGuard` (implementa `CanActivate`); `JwtAuthGuard.canActivate` pasa a ser `async` y devuelve `Promise<boolean>`. Con clave de servicio válida y `x-user-id` resoluble, deja `request.user` con el `User` cargado — igual que la estrategia JWT, así que `@CurrentUser()` sigue funcionando sin cambios en ningún controlador.

- [ ] **Step 1: Write the failing tests**

En `src/auth/service-auth.guard.spec.ts`:

```ts
describe('ServiceAuthGuard', () => {
  it('allows a request whose x-service-key matches SERVICE_API_KEY')      // → true
  it('rejects a request with a wrong x-service-key')                      // → UnauthorizedException
  it('rejects a request with no x-service-key')                           // → UnauthorizedException
  it('rejects every request when SERVICE_API_KEY is unset')               // clave en la petición, config vacía → UnauthorizedException
});
```

En `src/auth/jwt-auth.guard.spec.ts`:

```ts
describe('JwtAuthGuard', () => {
  it('returns true for a public route without touching the service key')
  it('loads the user and returns true for a valid service key with x-user-id')
    // request.user === el User del repositorio, buscado por ese id
  it('falls through to JWT when the service key is absent')
  it('rejects a valid service key whose x-user-id does not exist')        // repositorio → null → UnauthorizedException
  it('rejects a valid service key with a non-numeric x-user-id')          // 'abc' → UnauthorizedException, nunca NaN al repositorio
  it('rejects a service key that does not match')                         // no cae a JWT: UnauthorizedException
});
```

El repositorio de `User` y el `ConfigService` van mockeados; `ExecutionContext` se arma con `switchToHttp().getRequest()` devolviendo un objeto con `headers`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- src/auth`
Expected: FAIL — `Cannot find module './service-auth.guard'`.

- [ ] **Step 3: Implement `ServiceAuthGuard` in `src/auth/service-auth.guard.ts`**

`canActivate(context: ExecutionContext): boolean`. Lee `request.headers['x-service-key']` y lo compara con `configService.get<string>('SERVICE_API_KEY')`. Una clave esperada vacía rechaza siempre: un API sin clave configurada no abre la puerta.

- [ ] **Step 4: Implement the service path in `src/auth/jwt-auth.guard.ts`**

`async canActivate(context: ExecutionContext): Promise<boolean>`. Orden: ruta pública → `true`; clave de servicio presente y correcta → `parseInt(headers['x-user-id'], 10)`, y si es finito se busca el usuario y se asigna a `request.user`; clave presente e incorrecta → `UnauthorizedException`; clave ausente → `super.canActivate(context)`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- src/auth`
Expected: PASS, 10 pruebas.

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: PASS — las 15 suites de `main` siguen verdes. El guard es global: una regresión aquí rompe todos los controladores.

- [ ] **Step 7: Commit**

```bash
git add src/auth/service-auth.guard.ts src/auth/service-auth.guard.spec.ts src/auth/jwt-auth.guard.ts src/auth/jwt-auth.guard.spec.ts src/auth/auth.module.ts
git commit -m "feat(auth): allow service-key requests to act for a user"
```

---

### Task 2: `GET /api/transactions/channels/resolve`

**Files:**
- Modify: `src/transactions/transactions.controller.ts`
- Modify: `src/transactions/transactions.service.ts`
- Test: `src/transactions/transactions.service.spec.ts` (existe; añadir describe)

**Interfaces:**
- Consumes: `ServiceAuthGuard` de la Tarea 1; la entidad `UserChannel` y su tabla, **ya presentes en `main`** (migración `1773600004000-CreateUserChannelTable`): no hace falta migración.
- Produces: `GET /api/transactions/channels/resolve?channel=&chatId=` → `{ userId: number | null }`. Decorada con `@Public()` **y** `@UseGuards(ServiceAuthGuard)`: no hay usuario que autenticar todavía, y es la única ruta pública que el bot alcanza.

- [ ] **Step 1: Write the failing test**

En `src/transactions/transactions.service.spec.ts`:

```ts
describe('resolveUserByChannel', () => {
  it('returns the userId of a registered channel+chatId pair')   // → { userId: 1 }
  it('returns null when no channel matches')                     // → { userId: null }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- transactions.service`
Expected: FAIL — `resolveUserByChannel is not a function`.

- [ ] **Step 3: Implement `resolveUserByChannel(channel: string, chatId: string): Promise<{ userId: number | null }>` in `src/transactions/transactions.service.ts`**

Busca en el repositorio de `UserChannel` por `channel` y `chatId` y devuelve `{ userId: userChannel?.userId ?? null }`. La forma exacta está en `git show feat/agent-integration:src/transactions/transactions.service.ts` (líneas 228-231) — se porta, no se reinventa.

- [ ] **Step 4: Add the route in `src/transactions/transactions.controller.ts`**

`@Get('/channels/resolve')` con `@Public()` y `@UseGuards(ServiceAuthGuard)`, leyendo `@Query('channel')` y `@Query('chatId')`. **Debe quedar antes de cualquier `@Get('/channels/:id')`** para que Nest no la tome como parámetro.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- transactions.service`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/transactions/transactions.controller.ts src/transactions/transactions.service.ts src/transactions/transactions.service.spec.ts
git commit -m "feat(transactions): resolve a channel chatId to a userId for services"
```

---

### Task 3: Marca de "cuenta, no tarjeta"

**Files:**
- Modify: `src/database/entities/credit-card.entity.ts`
- Create: `src/database/migrations/<timestamp>-AddIsAccountToCreditCard.ts`
- Modify: `src/transactions/dto/credit-card.dto.ts`
- Test: `src/transactions/dto/credit-card.dto.spec.ts` (existe)

**Interfaces:**
- Produces: `CreditCard.isAccount: boolean` (columna `isAccount`, `NOT NULL DEFAULT false`), devuelta por `GET /api/transactions/credit-cards`. La Tarea 6 arma los botones con ella.

- [ ] **Step 1: Write the failing test**

En `src/transactions/dto/credit-card.dto.spec.ts`:

```ts
it('accepts isAccount true')                 // CreateCreditCardDTO válido
it('accepts a payload without isAccount')    // opcional: sigue válido
it('rejects a non-boolean isAccount')        // 'si' → error de validación
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- credit-card.dto`
Expected: FAIL — la propiedad no existe / `whitelist` la rechaza.

- [ ] **Step 3: Add `isAccount` to the entity and the DTOs**

En la entidad: `@Column({ default: false }) isAccount: boolean;`. En `CreateCreditCardDTO` y en el DTO de actualización: `@IsOptional() @IsBoolean() isAccount: boolean;`.

- [ ] **Step 4: Create the migration**

Run: `npm run migration:create -- --name=AddIsAccountToCreditCard`

`up`: `ALTER TABLE credit_card ADD COLUMN isAccount TINYINT NOT NULL DEFAULT 0`. `down`: `DROP COLUMN`. **No marca ninguna fila**: cuál es cuenta lo decide el dueño desde la pantalla de tarjetas. Un `UPDATE` con un id fijo escribiría datos de producción desde una migración, que es exactamente lo que no se hace.

- [ ] **Step 5: Run the tests and the migration against a local database**

Run: `npm test -- credit-card.dto` → PASS
Run: `npm run migration:run` contra la base local → la columna existe y las filas quedan en 0.

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: PASS, 15 suites.

- [ ] **Step 7: Commit**

```bash
git add src/database/entities/credit-card.entity.ts src/database/migrations src/transactions/dto/credit-card.dto.ts src/transactions/dto/credit-card.dto.spec.ts
git commit -m "feat(cards): mark a row as an account rather than a credit card"
```

---

### Task 4: Las cifras, como funciones puras

El corazón del plan. Aquí vive toda la aritmética del diseño, sin Telegram, sin HTTP y sin el modelo. Si algo de esto está mal, el bot miente con una cifra firmada.

**Files:**
- Create: `src/budget-figures/budget-figures.types.ts`
- Create: `src/budget-figures/budget-figures.ts`
- Test: `src/budget-figures/budget-figures.spec.ts`

**Interfaces:**
- Produces:
  - `statementMonthOf(chargeMonth: Date, closingDay: number): StatementMonth` donde `StatementMonth = { kind: 'exact'; year: number; month: number } | { kind: 'range'; first: { year: number; month: number }; second: { year: number; month: number } }`
  - `cardConsumptionOf(budgetMonth: BudgetMonthDTO, creditCardId: number): { declared: number; baseline: number } | null`
  - `cashPositionOf(month: MonthDTO): CashPosition`, con `CashPosition = { received: number; paidCash: number; unpaidCash: number; cashLeft: number }` — **`cashLeft` es POSITIVO cuando sobra plata**; el aviso mira `cashLeft < 0`
  - `shouldAlert(before: CashPosition, after: CashPosition, alertedToday: boolean): boolean` — toma los objetos, no números sueltos, **para que pasarle `freeAmount` no compile**: ese es justo el defecto que §7.4 existe para matar
  - Los tipos `BudgetMonthDTO`, `CardPaymentDTO`, `BudgetLine`, `BudgetExpenseLine`, `MonthDTO` en `budget-figures.types.ts`, copiados de `cuentas-claras-api:src/budget/dto/budget.dto.ts` (que en `main` **ya** trae `creditCard`, `paymentForCreditCardId`, `baseline` y `declared[]`).

- [ ] **Step 1: Write the failing tests**

```ts
describe('statementMonthOf', () => {
  // Cierre 31: el mes calendario es el ciclo, así que el extracto se puede nombrar.
  it('returns exact February for a December purchase on a card closing on 31', () => {
    expect(statementMonthOf(new Date(2026, 11, 22), 31))
      .toEqual({ kind: 'exact', year: 2027, month: 1 });
  });
  it('returns exact next month for any day of the month on a card closing on 31');

  // Cierre 15: dos compras del mismo mes caen en extractos distintos, y la línea
  // agregada del presupuesto solo puede estar en uno. El bot no elige por él.
  it('returns a range for a card closing on 15', () => {
    expect(statementMonthOf(new Date(2026, 11, 22), 15))
      .toEqual({ kind: 'range', first: { year: 2027, month: 1 }, second: { year: 2027, month: 2 } });
  });
  it('rolls the year over for a December purchase');   // 2026-12 → 2027
});

describe('cardConsumptionOf', () => {
  it('sums the declared estimates and returns the baseline of that card');
  it('returns null when the month declares no payment for that card');
  it('returns declared 0 with the baseline when the card has a payment and no charges');
});

describe('cashPositionOf', () => {
  // received − paidCash − unpaidCash. NO es freeAmount: freeAmount ignora
  // quién ya cobró y quién ya pagó, y restar lo pendiente sobre él lo contaría dos veces.
  it('counts only received incomes and only cash expenses', () => {
    // 2 ingresos (uno recibido), 3 gastos de caja (uno pagado), 1 cargo de tarjeta
    // → received = solo el recibido; paidCash = solo el pagado y de caja;
    //   unpaidCash = los dos de caja sin pagar; el cargo de tarjeta no entra en ninguno
  });
  it('ignores credit card rows entirely');
  it('returns a negative shortfall when what is left does not cover what is unpaid');
});

describe('shouldAlert', () => {
  it('is true when it was non-negative and is now negative');       // la transición
  it('is true when it was already negative and today has no alert yet');
  // Esta rama es la que hace que el aviso exista: el mes en curso YA está en
  // negativo (−651.254 medidos el 2026-12-22), así que un aviso solo-transición
  // no se dispararía nunca.
  it('is false when it was already negative and today already alerted');
  it('is false when it stays non-negative');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- budget-figures`
Expected: FAIL — `Cannot find module './budget-figures'`.

- [ ] **Step 3: Implement the four functions in `src/budget-figures/budget-figures.ts`**

`statementMonthOf`: con `closingDay >= 31` (o `>= los días del mes`) el cierre cae el último día, así que toda compra del mes se paga el mes siguiente → `exact`. Si no, una compra anterior o igual al cierre se paga el mes siguiente y una posterior el subsiguiente; como la línea agregada del presupuesto no puede distinguirlas, se devuelven las dos como `range`. Fechas con componentes locales.

`cardConsumptionOf`: busca en `budgetMonth.cardPayments` el elemento de ese `creditCardId` y devuelve `{ declared: Σ declared[i].estimate.amount, baseline }`.

`cashPositionOf`: recorre `monthIncomes` sumando solo `received`, y `monthExpenses` separando por `paid` y descartando toda fila con `creditCard === true`.

`shouldAlert`: `after.cashLeft < 0 && (before.cashLeft >= 0 || !alertedToday)`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- budget-figures`
Expected: PASS, 14 pruebas.

- [ ] **Step 5: Falsify one rule**

Cambia `shouldAlert` a `after < 0` y corre la suite: debe caer exactamente `is false when it was already negative and today already alerted`. Restaura. Esa prueba es la única defensa contra el aviso que se dispara en cada mensaje, y el mes en curso ya está en negativo.

- [ ] **Step 6: Commit**

```bash
git add src/budget-figures
git commit -m "feat(figures): the arithmetic behind every number the bot reports"
```

---

### Task 5: Escribir el gasto

**Files:**
- Modify: `src/finance-api/finance-api.service.ts`
- Create: `src/agent/expense-writer.ts`
- Test: `src/agent/expense-writer.spec.ts`

**Interfaces:**
- Consumes: nada de la Tarea 4.
- Produces:
  - En `FinanceApiService`: `getMonthByDate(userId, date)` (ya existe), `generateMonth(userId, date)`, `getExpenses(userId)`, `createExpense(userId, body)`, `addExpenseToMonth(userId, monthId, expenseId)`, `updateMonthExpense(userId, monthId, monthExpenseId, body)`, `getBudgetMonth(userId, year, month)`, `getCreditCards(userId)` (ya existe).
  - `registerExpense(api: FinanceApiService, input: RegisterExpenseInput): Promise<RegisterExpenseResult>` en `expense-writer.ts`, con
    `RegisterExpenseInput = { userId: number; name: string; amount: number; date: Date; creditCardId: number | null; expenseTypeId: number }`
    y `RegisterExpenseResult = { monthExpenseId: number; expenseId: number; lineName: string; createdLine: boolean; newMonthTotal: number }`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('registerExpense', () => {
  it('generates the month when it does not exist, then writes');
  it('treats a 403 from generate as the month already existing');   // no es un error
  it('reuses an existing expense line and adds to the month row', () => {
    // fila con amount 120000 + un gasto de 80000 → PATCH con 200000
  });
  it('creates a projectable monthly line when none matches', () => {
    // POST /expenses con projectable: true, frequency: 'MONTHLY',
    // dueDay = el día de la compra, y el nombre que trae el input
  });
  it('patches the amount after adding the line to the month');
    // seedExpenseAmount la sembró con expense.amount; sin el PATCH el mes
    // arranca con el total del mes anterior
  it('writes creditCard true and the creditCardId for a card purchase');
  it('writes creditCard false and no creditCardId for an account purchase');
  it('sums a second registration of the same kind on the same day');   // Review Focus 2
    // no vuelve a llamar addExpenseToMonth (sería 403): PATCH sobre la fila que ya está
});
```

Las llamadas al API van mockeadas; las aserciones son sobre los cuerpos exactos que se mandan.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- expense-writer`
Expected: FAIL — `Cannot find module './expense-writer'`.

- [ ] **Step 3: Add the API client methods in `src/finance-api/finance-api.service.ts`**

Mismo patrón que los métodos que ya hay: `firstValueFrom(this.http...)` con `headers: this.headers(userId)`. Rutas: `POST /months/generate/:date`, `GET /expenses`, `POST /expenses`, `POST /months/:monthId/addExpense/:expenseId`, `PATCH /months/:monthId/monthExpenses/:monthExpenseId`, `GET /budget/:year/:month`.

- [ ] **Step 4: Implement `registerExpense` in `src/agent/expense-writer.ts`**

Secuencia: resolver el mes de la fecha (generar y tolerar el 403) → buscar entre los gastos existentes uno cuyo nombre coincida con `name` → si no hay, crearlo con `projectable: true`, `frequency: 'MONTHLY'`, `isRecurring: true`, `dueDay` = día de la compra, `startAt` = primero del mes de la compra → si la fila no está en el mes, añadirla → PATCH con el monto acumulado y las banderas de caja.

**Ruling del plan:** `dueDay` es el día de la compra de la primera vez que se registra esa línea. El DTO lo exige y el diseño no lo fija; un día real es preferible a un número mágico, y hace que la atribución al extracto del presupuesto coincida con lo que el bot dijo al menos esa primera vez.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- expense-writer`
Expected: PASS, 8 pruebas.

- [ ] **Step 6: Commit**

```bash
git add src/agent/expense-writer.ts src/agent/expense-writer.spec.ts src/finance-api/finance-api.service.ts
git commit -m "feat(agent): write an expense the way the dashboard writes one"
```

---

### Task 6: Las cinco herramientas

**Files:**
- Rewrite: `src/agent/agent.tools.ts`
- Modify: `src/agent/agent.service.ts` (solo el `switch` de `executeTool`)
- Delete: los métodos de `transaction` y de mensajes pendientes en `src/finance-api/finance-api.service.ts`
- Delete: `src/pending-messages/` y su registro en `src/app.module.ts`
- Test: `src/agent/agent.tools.spec.ts`

**Interfaces:**
- Consumes: `registerExpense` (Tarea 5); `statementMonthOf`, `cardConsumptionOf`, `cashPositionOf`, `shouldAlert` (Tarea 4); `CreditCard.isAccount` (Tarea 3).
- Produces: `agentTools: Anthropic.Tool[]` con exactamente `register_expense`, `mark_expense_paid`, `budget_status`, `list_month_expenses`, `get_cards_and_accounts`. **Las seis anteriores se van**: las tres que leen `transaction` contestarían desde una tabla que nadie mantiene, y `register_transaction` escribe donde ninguna pantalla mira.

- [ ] **Step 1: Write the failing tests**

```ts
describe('agentTools', () => {
  it('exposes exactly the five tools of the design');
  it('exposes no tool that reads or writes the transaction table');
    // ninguna incluye 'transaction' en su nombre
  it('requires paidWith on register_expense');   // el único dato que se pregunta
});

describe('executeTool', () => {
  it('registers an account purchase as cash when paidWith is an account row', () => {
    // la fila con isAccount true → creditCard false, creditCardId null  (Review Focus 4)
  });
  it('reads the statement month budget for a card purchase and reports consumption');
  it('queries the next year when the statement month rolls over', () => {
    // compra del 2026-12 con tarjeta → GET /budget/2027/1   (Review Focus 3)
  });
  it('reports the API error instead of claiming the expense was registered', () => {
    // 401 o red caída → el resultado dice que no se registró  (Review Focus 5)
  });
  it('returns the cash figure and no card figure for an account purchase');
  it('marks a month expense row as paid', () => {
    // mark_expense_paid → PATCH /months/:monthId/monthExpenses/:id con { paid: true }.
    // Es la segunda de las dos cosas que el dueño pidió que el bot hiciera.
  });
  it('reports the rows that are still unpaid', () => {
    // list_month_expenses trae paid y creditCard por fila, que es lo que
    // necesita cashPositionOf
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- agent.tools`
Expected: FAIL — las herramientas viejas siguen ahí; `exposes exactly the five tools` cae.

- [ ] **Step 3: Rewrite `src/agent/agent.tools.ts`**

Cinco definiciones. `register_expense` recibe `name`, `amount`, `date` (YYYY-MM-DD), `paidWith` (el id de la fila de `credit_card`, o `'cuenta'`) y `expenseTypeId`. Las descripciones son del constructor (§9 del diseño), con una regla fija: ninguna menciona transacciones ni notificaciones bancarias.

- [ ] **Step 4: Rewrite the `switch` in `executeTool` and delete the dead code**

Cada rama llama al método del cliente o a `registerExpense`. El error del API se devuelve como resultado de la herramienta —para que el modelo lo cuente— y nunca se traga. `src/pending-messages/` se borra entero: depende de endpoints que no se portan.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- agent`
Expected: PASS.

- [ ] **Step 6: Run the whole suite and the build**

Run: `npm test && npm run build`
Expected: PASS y compila — borrar el módulo de mensajes pendientes toca `app.module.ts` y el cron.

- [ ] **Step 7: Commit**

```bash
git add src/agent src/finance-api/finance-api.service.ts src/app.module.ts
git rm -r src/pending-messages
git commit -m "feat(agent): five tools that read and write what the budget reads"
```

---

### Task 7: Los botones

**Files:**
- Modify: `src/channels/telegram/telegram.update.ts`
- Test: `src/channels/telegram/telegram.update.spec.ts`

**Interfaces:**
- Consumes: `get_cards_and_accounts` por el cliente del API (Tarea 6).
- Produces: `@On('callback_query')` que mete lo que diga el botón en `agent.handleMessage(userId, text)` **como si el dueño lo hubiera escrito**. El historial en Redis lleva el contexto, así que el agente continúa sin máquina de estados.

- [ ] **Step 1: Write the failing tests**

```ts
describe('TelegramUpdate', () => {
  it('feeds the callback data to the agent as if it were a typed message');
  it('answers the callback query so Telegram stops showing the spinner');
  it('ignores a callback with no data');
  it('still resolves the user by chatId before calling the agent');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- telegram.update`
Expected: FAIL — no hay manejador de `callback_query`.

- [ ] **Step 3: Add the handler and the keyboard helper**

El manejador llama a `ctx.answerCbQuery()` y luego al agente con el texto del botón. El teclado se arma con las filas de `credit_card`: una por tarjeta (`isAccount === false`) más una de "de la cuenta".

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- telegram.update`
Expected: PASS, 4 pruebas.

- [ ] **Step 5: Commit**

```bash
git add src/channels/telegram
git commit -m "feat(telegram): answer the card question with one tap"
```

---

### Task 8: Lo que el bot dice

**Files:**
- Modify: `src/agent/agent.service.ts` (`buildSystemPrompt` y el armado de la respuesta)
- Create: `src/agent/reply.ts`
- Test: `src/agent/reply.spec.ts`

**Interfaces:**
- Consumes: todo lo de la Tarea 4, y de la Tarea 7 el contrato de los botones: `get_cards_and_accounts` devuelve un indicador `askingPayment` y `handleMessage` recibe un tercer callback por el que Telegram se entera de que debe mostrar el teclado. **La Tarea 8 no puede quitar esa llamada**: si se pierde, el teclado deja de aparecer y el dueño vuelve a escribir el nombre de la tarjeta a mano, que es justo lo que §7.3 existe para evitar.
- Produces:
  - `buildReply(result: RegisterExpenseResult, figures: ReplyFigures): string`, donde

```ts
type ReplyFigures = {
  freeAmount: number;
  cashBefore: number | null;           // null cuando el mes no se pudo leer; distinto de 0
  statement: StatementMonth | null;
  consumption: Array<{
    year: number;
    month: number;
    figures: { declared: number; baseline: number } | null;
  }>;
  alert: boolean;
};
```

  Esta es la forma que la Tarea 6 YA devuelve; verificada contra `tool-handlers.ts`. Tres cosas que se rompen si se leen mal: **`consumption` es una lista** con una entrada por mes candidato del extracto (dos si es un rango, y §7.2a prohíbe colapsarlas), cada entrada trae su propio `year`/`month`; **`figures` puede ser `null`** dentro de una entrada, que no es lo mismo que `{declared: 0, baseline: 0}`; y **`baseline` puede ser 0 legítimamente con `declared > 0`**, así que la respuesta no puede decir "de los ~$0 que sueles pagar".
  - En `ConversationService`: `wasAlertedToday(userId: number): Promise<boolean>` y `markAlertedToday(userId: number): Promise<void>`, sobre la clave `alert:<userId>:<YYYY-MM-DD>` con TTL de 48 horas. Es lo que alimenta el tercer parámetro de `shouldAlert`; sin esa marca el aviso no puede respetar el tope de una vez al día.

- [ ] **Step 1: Write the failing tests**

```ts
describe('buildReply', () => {
  it('always states the amount that was written');          // Review Focus 1
  it('reports the free amount and no statement for an account purchase');
  it('says this month does not change for a card purchase');
  it('reports consumption against the baseline for a card purchase');
  it('names the statement month for an exact statement');    // "extracto de febrero"
  it('says both months for a range', () => {
    // "en el extracto de enero o febrero, según el corte" — nunca inventa precisión
  });
  it('says the line is new when one was created');
  it('appends the alert when the registration crosses the line');
  it('does not append the alert when it was already negative');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- reply`
Expected: FAIL — `Cannot find module './reply'`.

- [ ] **Step 3: Implement `buildReply` in `src/agent/reply.ts`**

Montos en pesos colombianos con separador de miles. El formato de las respuestas está en §7.2 del diseño; el texto exacto es del constructor, con dos reglas que no se mueven: el monto aparece siempre, y el mes del extracto solo se nombra cuando `statement.kind === 'exact'`.

**Quién redacta la respuesta de un registro:** `agent.service` intercepta el resultado de `register_expense` y arma la respuesta con `buildReply`. El texto que el modelo escriba por su cuenta no es lo que ve el dueño para un registro. Razón: §7.2a y §7.4 son reglas sobre qué se puede y no se puede afirmar de una cifra de plata, y una regla así vive en código, no en la redacción de un prompt. Para todo lo demás (preguntas, aclaraciones, marcar pagado) responde el modelo.

- [ ] **Step 4: Add the daily alert marker in `src/conversation/conversation.service.ts`**

Dos métodos sobre la misma conexión de Redis que ya usa el historial, con la fecha en componentes locales. Pruebas en `src/conversation/conversation.service.spec.ts`:

```ts
it('reports no alert for a user who has not been alerted today');
it('reports an alert after marking it');
it('keys the marker by day, so yesterday does not count');
```

- [ ] **Step 5: Rewrite `buildSystemPrompt` in `src/agent/agent.service.ts`**

Dice qué hace el bot (registrar, marcar pagado, contar cómo va el mes), que pregunta solo de dónde sale la plata, y que asume fecha, línea y tipo diciéndolo.

**Dos instrucciones que el prompt DEBE llevar, porque sin ellas los botones de la Tarea 7 no sirven:**

1. Cuando vaya a preguntar de dónde salió la plata, el modelo **debe** llamar `get_cards_and_accounts` con `askingPayment: true`. Ese indicador es lo único que hace aparecer el teclado, y si el modelo lo omite la pérdida es **indetectable por construcción**: no hay señal que distinga "preguntó sin el indicador" de "no preguntó", así que ningún registro puede delatarlo. El prompt es la única mitigación.
2. Cuando el dueño conteste tocando un botón, el texto que llega trae el medio de pago tal cual lo puso el teclado; el modelo debe pasar `'cuenta'` para la cuenta de ahorros y el id numérico para una tarjeta, no el texto visible del botón.

**Y una regla sobre el prompt entero, no sobre esos dos puntos:** no menciona notificaciones bancarias ni transacciones. El pipeline que las producía está abandonado y las seis herramientas que las leían ya no existen.

El prompt que hay HOY todavía describe las seis herramientas borradas y le ordena al modelo llamar `register_transaction` "de inmediato". **La rama no funciona hasta que este paso aterrice**, y por eso no se despliega antes.

La fecha va en **componentes locales**, nunca `toISOString()`: con UTC-5 eso nombra mañana después de las 19:00, y el mes siguiente el día 31. Es el mismo cuidado que tienen las Tareas 4, 5 y 6, y el prompt es el último sitio donde faltaba.

Una prueba más, para que el prompt y las herramientas no puedan volver a separarse:

```ts
it('names every tool it exposes and none that it does not', () => {
  // los cinco nombres de agentTools presentes en buildSystemPrompt()
  // y ninguno de los seis viejos
});
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm test -- reply conversation`
Expected: PASS, 12 pruebas.

- [ ] **Step 7: Run the whole suite and the build**

Run: `npm test && npm run build`
Expected: PASS y compila.

- [ ] **Step 8: Commit**

```bash
git add src/agent/reply.ts src/agent/reply.spec.ts src/agent/agent.service.ts src/conversation
git commit -m "feat(agent): say the figure that actually changed"
```

---

## Verificación de extremo a extremo (antes de entregar)

Las pruebas usan mocks del API. Antes de dar la rama por buena, una pasada contra el API real **en local**, nunca en producción:

1. Levantar el API de la rama `feat/bot-api-prereqs` contra la base local con las migraciones corridas.
2. Sembrar `SERVICE_API_KEY` en los dos lados y una fila de `user_channel` con un chatId de prueba.
3. Registrar un gasto de caja y uno de tarjeta por el bot.
4. Comprobar en la base: `month_expense` tiene la fila, con `creditCard` correcto; y `GET /api/budget/<año>/<mes>` refleja el cambio.
5. Comprobar la identidad de la regla de caja en el mes tocado: **Σ (líneas con `creditCard === false`, tal como las reporta el API) === `cashOutflow`**.

**Corrección: la primera versión de este paso sumaba además `Σ cardPayments[].amount`, y eso DOBLE CONTABA.** Verificado contra el API real el 2026-12-22: una línea que paga una tarjeta (`paymentForCreditCardId`) ES una línea de caja, y el API ya la reporta con la cifra elevada. `cardPayments[]` no es un sumando aparte: es la *vista* de esas mismas líneas con su cálculo de piso.

Lo verificado de extremo a extremo con el escritor real contra el API real:

- Un cargo del 22-dic a una tarjeta de corte 15 aterriza en el extracto de **febrero 2027**, no en diciembre — el ciclo de facturación funciona.
- Ese cargo **eleva** el pago de la tarjeta de su piso de 30.000 a 45.000 (`amount: max(baseline, Σ declared)`), y `declared` lo lista por nombre.
- `cashOutflow` de febrero (145.000) usa la cifra **elevada**, no el monto propio de la línea (30.000).
- La identidad, bien enunciada, se cumple: 100.000 + 45.000 = 145.000 === `cashOutflow`.

Este paso es el que detectaría que el bot escribió una fila que rompe el presupuesto, y es la razón por la que se corre.
