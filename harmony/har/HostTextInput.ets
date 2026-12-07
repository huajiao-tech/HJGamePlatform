const keyboardActions = new Map<string, EnterKeyType>([
  ['done', EnterKeyType.Done],
  ['send', EnterKeyType.Send],
  ['search', EnterKeyType.Search],
  ['go', EnterKeyType.Go],
  ['next', EnterKeyType.Next],
]);

const keyboardTypes = new Map<string, InputType>([
  ['password', InputType.Password],
  ['email', InputType.Email],
  ['number', InputType.Number],
  ['digit', InputType.NUMBER_DECIMAL],
  ['tel', InputType.PhoneNumber],
]);

@Observed
export class HostTextInputRequest {
  value: string;
  readonly action: EnterKeyType;
  readonly keyboard: InputType;
  readonly limit: number;
  readonly background: number;
  readonly underline: boolean;
  readonly alignment: TextAlign;

  constructor(value?: string, action?: string, keyboard?: string, limit?: number,
    background?: number, underline?: boolean, alignment?: number) {
    this.value = value ?? '';
    this.action = keyboardActions.get(action ?? '') ?? EnterKeyType.Done;
    this.keyboard = keyboardTypes.get(keyboard ?? '') ?? InputType.Normal;
    this.limit = limit !== undefined && limit > 0 ? limit : 65536;
    this.background = background ?? 0xFFFFFFFF;
    this.underline = underline ?? false;
    this.alignment = [TextAlign.Start, TextAlign.Center, TextAlign.End][alignment ?? 0] ?? TextAlign.Start;
  }
}

@CustomDialog
export struct HostTextInput {
  @ObjectLink request: HostTextInputRequest;
  controller?: CustomDialogController;
  onInput: (text: string) => void = () => {};
  onFinish: (confirmed: boolean) => void = () => {};

  build() {
    Row({ space: 12 }) {
      TextInput({ text: this.request.value })
        .layoutWeight(1)
        .type(this.request.keyboard)
        .enterKeyType(this.request.action)
        .maxLength(this.request.limit)
        .textAlign(this.request.alignment)
        .backgroundColor(this.request.background)
        .showUnderline(this.request.underline)
        .defaultFocus(true)
        .onChange((text: string) => this.onInput(text))
        .onSubmit(() => this.onFinish(true))
      Button('完成')
        .onClick(() => this.onFinish(false))
    }
    .width('100%')
    .padding(12)
    .backgroundColor(Color.White)
  }
}
