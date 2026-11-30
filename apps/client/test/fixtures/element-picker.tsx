import { mount, signal, Storage, View } from "nsh";
import { Button, Field, Modal } from "../../src/components";
import {
  createElementPicker,
  ElementPickerOverlay,
  ElementPicking,
} from "../../src/components/element-picker";
import { Header } from "../../src/ui";

function Fixture() {
  const picker = createElementPicker();
  const text = signal("");
  const dialog = signal(false);
  const window = signal(true);
  void Storage.getItem("fixture.no-window-overlay").then((value) => {
    if (value) window.set(false);
  });
  return (
    <ElementPicking.Provider value={picker}>
      <View style={{ flex: 1 }}>
        <Header title="Page" layout="desktop">
          <Button label="In header" onPress={() => {}} />
        </Header>
        <Button label="Plain" onPress={() => {}} />
        <Button label="Open dialog" onPress={() => dialog.set(true)} />
        <Field
          label="Message"
          value={text()}
          onChange={(value) => text.set(value)}
        />
        <If when={dialog()}>
          <Modal title="Dialog" modalFocus onClose={() => dialog.set(false)}>
            <Button label="Inside" onPress={() => {}} />
          </Modal>
        </If>
      </View>
      {/* Without the window's own, only a dialog can draw what is outlined. */}
      <If when={window()}>
        <ElementPickerOverlay />
      </If>
    </ElementPicking.Provider>
  );
}
mount(() => <Fixture />);
