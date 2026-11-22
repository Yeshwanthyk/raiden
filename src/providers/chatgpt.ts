import { Effect, Option, Schema } from "effect";

const ISSUER = "https://auth.openai.com";

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";

export const DEVICE_CODE_TTL_MS = 15 * 60_000;

export const RENEW_BEFORE_MS = 60 * 60_000;

export const Device = Schema.Struct({
  deviceAuthId: Schema.String,
  userCode: Schema.String,
  intervalMs: Schema.Number,
});

export type Device = typeof Device.Type;

export const ChatGptLogin = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.String,
  idToken: Schema.String,
  accountId: Schema.String,
  expiresAt: Schema.Number,
});

export type ChatGptLogin = typeof ChatGptLogin.Type;

export class ChatGptFailed extends Schema.TaggedError<ChatGptFailed>()("ChatGptFailed", {
  step: Schema.Literals(["sign-in", "refresh"]),
  reason: Schema.String,
}) {
  get refusal() {
    return `ChatGPT ${this.step} failed: ${this.reason}.`;
  }
}

type Step = ChatGptFailed["step"];

const DeviceAnswer = Schema.Struct({
  device_auth_id: Schema.String,
  user_code: Schema.String,
  interval: Schema.String,
});

const Authorization = Schema.Struct({
  authorization_code: Schema.String,
  code_verifier: Schema.String,
});

const Tokens = Schema.Struct({
  id_token: Schema.String,
  access_token: Schema.String,
  refresh_token: Schema.String,
});

const Refreshed = Schema.Struct({
  access_token: Schema.String,
  id_token: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
});

const Claims = Schema.Struct({
  exp: Schema.optional(Schema.Number),
  chatgpt_account_id: Schema.optional(Schema.String),
  "https://api.openai.com/auth": Schema.optional(
    Schema.Struct({ chatgpt_account_id: Schema.optional(Schema.String) }),
  ),
});

const Coded = Schema.Struct({ code: Schema.optional(Schema.String) });

const ErrorAnswer = Schema.Struct({
  code: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Union([Schema.String, Coded])),
});

const errorOf = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorAnswer));

const claimsOf = Schema.decodeUnknownOption(Schema.fromJsonString(Claims));

const isCoded = Schema.is(Coded);

const reach = (step: Step, url: string, init: RequestInit) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, init);

      return { status: response.status, ok: response.ok, text: await response.text() };
    },
    catch: (thrown) => new ChatGptFailed({ step, reason: String(thrown) }),
  });

type Answer = Effect.Success<ReturnType<typeof reach>>;

const codeOf = (answer: Answer) =>
  Option.getOrUndefined(
    Option.map(errorOf(answer.text), ({ code, error }) =>
      isCoded(error) ? (code ?? error.code) : (code ?? error),
    ),
  );

const decoded = <S extends Schema.Decoder<unknown>>(step: Step, answer: Answer, schema: S) =>
  answer.ok
    ? Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(answer.text), {
        onNone: () =>
          Effect.fail(new ChatGptFailed({ step, reason: "an answer raiden can't read" })),
        onSome: (value) => Effect.succeed(value),
      })
    : Effect.fail(
        new ChatGptFailed({ step, reason: `${answer.status} ${codeOf(answer) ?? ""}`.trim() }),
      );

const payload = (jwt: string) => {
  try {
    return Option.some(atob((jwt.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/")));
  } catch {
    return Option.none();
  }
};

export const loginOf = (
  step: Step,
  tokens: { access_token: string; id_token: string; refresh_token: string },
) => {
  const identity = Option.getOrUndefined(Option.flatMap(payload(tokens.id_token), claimsOf));

  const access = Option.getOrUndefined(Option.flatMap(payload(tokens.access_token), claimsOf));

  const accountId =
    identity?.["https://api.openai.com/auth"]?.chatgpt_account_id ?? identity?.chatgpt_account_id;

  return accountId === undefined || access?.exp === undefined
    ? Effect.fail(new ChatGptFailed({ step, reason: "the tokens name no account or expiry" }))
    : Effect.succeed({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        idToken: tokens.id_token,
        accountId,
        expiresAt: access.exp * 1000,
      } satisfies ChatGptLogin);
};

const json = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const form = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(body).toString(),
});

export const begin = Effect.fnUntraced(function* () {
  const answer = yield* reach(
    "sign-in",
    `${ISSUER}/api/accounts/deviceauth/usercode`,
    json({ client_id: CLIENT_ID }),
  );

  const body = yield* decoded("sign-in", answer, DeviceAnswer);

  const interval = Number(body.interval);

  return Number.isFinite(interval) && interval >= 1
    ? ({
        deviceAuthId: body.device_auth_id,
        userCode: body.user_code,
        intervalMs: interval * 1000,
      } satisfies Device)
    : yield* new ChatGptFailed({ step: "sign-in", reason: "an interval raiden can't read" });
});

export const poll = Effect.fnUntraced(function* (device: Device) {
  const answer = yield* reach(
    "sign-in",
    `${ISSUER}/api/accounts/deviceauth/token`,
    json({ device_auth_id: device.deviceAuthId, user_code: device.userCode }),
  );

  if (
    (answer.status === 403 || answer.status === 404) &&
    codeOf(answer) === "deviceauth_authorization_pending"
  ) {
    return "pending" as const;
  }

  const authorization = yield* decoded("sign-in", answer, Authorization);

  const tokens = yield* reach(
    "sign-in",
    `${ISSUER}/oauth/token`,
    form({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code: authorization.authorization_code,
      redirect_uri: `${ISSUER}/deviceauth/callback`,
      code_verifier: authorization.code_verifier,
    }),
  );

  return yield* loginOf("sign-in", yield* decoded("sign-in", tokens, Tokens));
});

export const renew = Effect.fnUntraced(function* (current: ChatGptLogin) {
  const answer = yield* reach(
    "refresh",
    `${ISSUER}/oauth/token`,
    form({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: current.refreshToken,
      scope: "openid profile email",
    }),
  );

  const tokens = yield* decoded("refresh", answer, Refreshed);

  return yield* loginOf("refresh", {
    access_token: tokens.access_token,
    id_token: tokens.id_token ?? current.idToken,
    refresh_token: tokens.refresh_token ?? current.refreshToken,
  });
});
