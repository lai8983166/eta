import type { JSX, ListRef } from "nsh";
import { effect, List, untracked, View } from "nsh";
import { onWindows } from "../../../app/platform";
import { Button, grow, Label } from "../../../components";
import { wheelScroll } from "../../../components/scroll-follow";
import { control, space } from "../../../components/tokens";
import { uiText } from "../../../i18n";
import { problemText } from "../../../services/problem-text";

/** Rows that stay where they are while others arrive above and below them. */
export function FeedList<T>(props: {
  items: readonly T[];
  id: (item: T) => string;
  /** A row's height before it is measured. */
  rowHeight: number;
  /** Keep the first row in place too when something newer comes above it. */
  hold?: boolean;
  row: (item: () => T) => JSX.Element;
  header?: () => JSX.Element;
  footer?: () => JSX.Element;
}) {
  let list: ListRef | undefined;
  let offset = 0;
  const glide = wheelScroll((y, animated) =>
    list?.scrollToOffset({ offset: y, animated }),
  );
  // A reader at the top goes on seeing the newest.
  effect(() => {
    void props.items[0];
    if (untracked(() => offset <= 0 && !props.hold))
      queueMicrotask(() =>
        list?.scrollToOffset({ offset: 0, animated: false }),
      );
  });
  return (
    <List
      style={grow}
      ref={(node) => {
        list = node;
      }}
      each={props.items}
      keyExtractor={props.id}
      estimatedItemSize={props.rowHeight}
      scrollbar={false}
      scrollEventThrottle={16}
      onScroll={(event) => {
        offset = event.offset.y;
        if (onWindows) glide.onScroll(event);
      }}
      header={props.header}
      footer={props.footer}
    >
      {(item) => {
        const row = props.row(item);
        return onWindows ? <View onWheel={glide.onWheel}>{row}</View> : row;
      }}
    </List>
  );
}

/** The end of a list read a page at a time: the next page, or why the last one did not come. */
export function MoreButton(props: {
  more: boolean;
  busy: boolean;
  problem: unknown;
  phone: boolean;
  onPress: () => void;
}) {
  return (
    <>
      <If when={props.problem}>
        <Label
          variant="small"
          tone="red"
          style={{ paddingHorizontal: space[16], paddingTop: space[12] }}
        >
          {problemText(props.problem)}
        </Label>
      </If>
      <If when={props.more}>
        <View style={{ alignItems: "center", padding: space[12] }}>
          <Button
            label={uiText("diagnosticsLoadMore")}
            size={props.phone ? control.touch : control.sm}
            busy={props.busy}
            onPress={props.onPress}
          />
        </View>
      </If>
    </>
  );
}
