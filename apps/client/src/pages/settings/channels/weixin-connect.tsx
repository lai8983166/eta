import type { ChannelResults, WeixinLoginView } from "@eta/client-contracts";
import { cleanup, Image, signal, untracked, View } from "nsh";
import qrCode from "qrcode-generator";
import { Button, colors, Field, Label, row } from "../../../components";
import { control, space, weight } from "../../../components/tokens";
import { uiText } from "../../../i18n";
import { useHost } from "../../../services/host";
import { WarningLine } from "../section";
import {
  channelProblem,
  loginCredentials,
  loginFailureKey,
  loginRenewedLabel,
  loginStateLabel,
} from "./model";

/** The gateway holds a status request for up to 35 s; the wire waits longer than that. */
const STATUS_TIMEOUT_MS = 50_000;
/** A pause between two status requests, so a reply that comes at once is not asked again at once. */
const GAP_MS = 300;
const qrSize = { phone: 180, wide: 160 } as const;

type Credentials = NonNullable<ReturnType<typeof loginCredentials>>;

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The QR code, drawn from the text the gateway gave. */
function qrImage(text: string): string {
  const image = qrCode(0, "M");
  image.addData(text);
  image.make();
  return `data:image/svg+xml;base64,${btoa(image.createSvgTag(4, 16))}`;
}

/**
 * Adds a WeChat account by QR code: it asks the host for a code, follows the login while the
 * person scans and confirms (and types the verification code if WeChat asks for one), and hands
 * over the token. Leaving while it waits cancels it. The token goes to the form's field, not
 * anywhere else; the person still saves the channel.
 */
export function WeixinConnect(props: {
  phone: boolean;
  onConnected: (credentials: Credentials) => void;
}) {
  const host = useHost();
  const c = colors();
  const view = signal<WeixinLoginView | undefined>(undefined);
  const image = signal("");
  const renewed = signal<Parameters<typeof uiText>[0] | undefined>(undefined);
  const starting = signal(false);
  const connected = signal(false);
  const problem = signal("");
  const code = signal("");
  /** Each follow-up of a login has a number; one that is no longer the latest stops. */
  let generation = 0;

  const cancelQuietly = (sessionId: string) =>
    void host
      .call("channels", "weixinLoginCancel", { sessionId })
      .catch(() => {});

  /** Takes in what the host said; true when the login goes on by itself. */
  function apply(next: WeixinLoginView): boolean {
    if (next.state === "confirmed") {
      const credentials = loginCredentials(next);
      view.set(undefined);
      if (credentials) {
        connected.set(true);
        props.onConnected(credentials);
      } else problem.set(uiText("channelScanIncomplete"));
      return false;
    }
    if (next.state === "failed") {
      view.set(undefined);
      const key = loginFailureKey(next.reason);
      if (key) problem.set(uiText(key));
      else if (next.reason !== "cancelled" && next.message)
        problem.set(next.message);
      return false;
    }
    if (next.qrUrl && next.qrUrl !== untracked(view)?.qrUrl)
      image.set(qrImage(next.qrUrl));
    renewed.set(
      next.renewed
        ? loginRenewedLabel[next.renewed]
        : next.state === "wait"
          ? untracked(renewed)
          : undefined,
    );
    view.set(next);
    // A login that waits for a code is not asked again before it has one.
    return next.state !== "verify";
  }

  async function follow(sessionId: string, verifyCode?: string) {
    const mine = ++generation;
    let sent = verifyCode;
    for (;;) {
      let next: WeixinLoginView;
      try {
        next = await host.call<ChannelResults["weixinLoginStatus"]>(
          "channels",
          "weixinLoginStatus",
          sent ? { sessionId, verifyCode: sent } : { sessionId },
          { timeoutMs: STATUS_TIMEOUT_MS },
        );
      } catch (failure) {
        if (mine !== generation) return;
        view.set(undefined);
        problem.set(channelProblem(failure));
        cancelQuietly(sessionId);
        return;
      }
      if (mine !== generation) return;
      sent = undefined;
      if (!apply(next)) return;
      await pause(GAP_MS);
      if (mine !== generation) return;
    }
  }

  async function start() {
    if (starting() || view()) return;
    starting.set(true);
    problem.set("");
    connected.set(false);
    code.set("");
    renewed.set(undefined);
    try {
      const first = await host.call<ChannelResults["weixinLoginStart"]>(
        "channels",
        "weixinLoginStart",
        {},
      );
      apply(first);
      void follow(first.sessionId);
    } catch (failure) {
      problem.set(channelProblem(failure));
    } finally {
      starting.set(false);
    }
  }

  function cancel() {
    const now = view();
    generation++;
    view.set(undefined);
    renewed.set(undefined);
    if (now) cancelQuietly(now.sessionId);
  }

  function send() {
    const now = view();
    const typed = code().trim();
    if (!now || now.state !== "verify" || typed === "") return;
    code.set("");
    void follow(now.sessionId, typed);
  }

  cleanup(() => {
    generation++;
    const now = untracked(view);
    if (now) cancelQuietly(now.sessionId);
  });

  const size = props.phone ? control.touch : control.md;
  const state = () => {
    const now = view();
    return now && now.state in loginStateLabel
      ? loginStateLabel[now.state as keyof typeof loginStateLabel]
      : undefined;
  };

  return (
    <View style={{ gap: space[8] }}>
      <Label variant="small" weight={weight.strong}>
        {uiText("channelScanTitle")}
      </Label>
      <If
        when={view()}
        else={
          <View style={{ gap: space[8] }}>
            <If when={!connected()}>
              <Label variant="small" tone="muted">
                {uiText("channelScanHint")}
              </Label>
            </If>
            <If when={connected()}>
              <Label variant="small" tone="muted">
                {uiText("channelScanDone")}
              </Label>
            </If>
            <If when={problem()}>
              <WarningLine text={problem()} />
            </If>
            <View style={{ ...row, justifyContent: "flex-start" }}>
              <Button
                label={
                  starting()
                    ? uiText("channelScanStarting")
                    : problem() || connected()
                      ? uiText("channelScanRetry")
                      : uiText("channelScanStart")
                }
                icon="plus"
                size={size}
                disabled={starting()}
                onPress={() => void start()}
              />
            </View>
          </View>
        }
      >
        <View style={{ gap: space[8] }}>
          <If when={renewed()}>
            {(key) => (
              <Label variant="small" tone="muted">
                {uiText(key())}
              </Label>
            )}
          </If>
          <View
            style={{
              alignSelf: "center",
              backgroundColor: "#ffffff", // design-value: a QR code is read black on white in either theme
              borderWidth: 1,
              borderColor: c().border,
              padding: space[12],
            }}
          >
            <Image
              src={image()}
              style={
                props.phone
                  ? { width: qrSize.phone, height: qrSize.phone }
                  : { width: qrSize.wide, height: qrSize.wide }
              }
              fadeDuration={0}
              accessibilityLabel={uiText("channelScanQr")}
            />
          </View>
          <If when={state()}>
            {(key) => <Label variant="small">{uiText(key())}</Label>}
          </If>
          <If when={view()?.state === "verify"}>
            <If when={view()?.wrongCode}>
              <WarningLine text={uiText("channelScanWrongCode")} />
            </If>
            <View style={{ ...row, gap: space[8] }}>
              <Field
                label={uiText("channelScanCode")}
                value={code()}
                compact
                autoFocus
                style={{
                  flex: 1,
                  minWidth: 0,
                  ...(props.phone
                    ? { height: control.touch, paddingHorizontal: space[12] }
                    : {}),
                }}
                onChange={code.set}
                onSubmit={send}
              />
              <Button
                label={uiText("channelScanCodeSend")}
                size={size}
                disabled={code().trim() === ""}
                onPress={send}
              />
            </View>
          </If>
          <View style={{ ...row, justifyContent: "flex-start" }}>
            <Button
              label={uiText("channelScanCancel")}
              size={size}
              onPress={cancel}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
