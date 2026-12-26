/** @jest-environment jsdom */

const { addNode, attachListeners, removeNode } = jest.requireActual(
  'react-native-web/dist/cjs/modules/useResponderEvents/ResponderSystem',
);

const mouse = (target: HTMLElement, type: 'mousedown' | 'mouseup', button = 0) => {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, button }));
};

const touch = (target: HTMLElement, type: 'touchstart' | 'touchend') => {
  const point = { identifier: 0, target, pageX: 3, pageY: 3 };
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    changedTouches: { value: [point] },
    touches: { value: type === 'touchstart' ? [point] : [] },
  });
  target.dispatchEvent(event);
};

it('ignores releases with no tracked start and leaves primary presses working', () => {
  attachListeners();
  const target = document.createElement('button');
  document.body.appendChild(target);
  const onRelease = jest.fn();
  addNode(1, target, { onStartShouldSetResponder: () => true, onResponderRelease: onRelease });
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    mouse(target, 'mouseup');
    mouse(target, 'mousedown', 2);
    mouse(target, 'mouseup', 2);
    touch(target, 'touchend');

    expect(warn).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();

    mouse(target, 'mousedown');
    mouse(target, 'mouseup', 2);
    expect(onRelease).not.toHaveBeenCalled();
    mouse(target, 'mouseup');
    expect(onRelease).toHaveBeenCalledTimes(1);

    touch(target, 'touchstart');
    touch(target, 'touchend');
    expect(onRelease).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    removeNode(1);
    target.remove();
  }
});
