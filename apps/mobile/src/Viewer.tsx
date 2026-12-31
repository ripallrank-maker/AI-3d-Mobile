import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { PanResponder, PixelRatio, Platform, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import type { SceneDoc } from '@ai3d/shared';
import { SceneView } from './SceneView';

export interface ViewerHandle {
  resetCamera(): void;
}
interface Props {
  doc: SceneDoc;
  selectedId: string | null;
  /** Height at the bottom hidden behind a panel. */
  covered: number;
  onSelect(id: string | null): void;
}

/** Midpoint and spread of the fingers on the screen. */
function touchState(e: GestureResponderEvent) {
  const { touches, pageX, pageY } = e.nativeEvent;
  if (!touches || touches.length < 2) {
    const t = touches?.[0] ?? { pageX, pageY };
    return { fingers: 1, x: t.pageX, y: t.pageY, spread: 0 };
  }
  const [a, b] = touches;
  return {
    fingers: 2,
    x: (a.pageX + b.pageX) / 2,
    y: (a.pageY + b.pageY) / 2,
    spread: Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)),
  };
}

export const Viewer = forwardRef<ViewerHandle, Props>(function Viewer({ doc, selectedId, covered, onSelect }, ref) {
  const view = useRef<SceneView | null>(null);
  const layout = useRef({ width: 0, height: 0 });
  const latest = useRef({ doc, selectedId, covered, onSelect });
  latest.current = { doc, selectedId, covered, onSelect };
  const [error, setError] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({ resetCamera: () => view.current?.resetCamera() }), []);

  const resize = () => {
    const { width, height } = layout.current;
    const ratio = PixelRatio.get();
    view.current?.resize(Math.round(width * ratio), Math.round(height * ratio));
    view.current?.setCovered(latest.current.covered * ratio);
  };

  const onContextCreate = useCallback((gl: ExpoWebGLRenderingContext) => {
    const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
    try {
      view.current?.dispose();
      view.current = new SceneView(gl, fail);
      view.current.setDoc(latest.current.doc);
      view.current.select(latest.current.selectedId);
      resize();
    } catch (e) {
      fail(e);
    }
  }, []);

  useEffect(() => {
    view.current?.setDoc(doc);
    view.current?.select(selectedId);
  }, [doc, selectedId]);
  useEffect(() => view.current?.setCovered(covered * PixelRatio.get()), [covered]);
  useEffect(() => () => {
    view.current?.dispose();
    view.current = null;
  }, []);

  const responder = useMemo(() => {
    let last = { fingers: 0, x: 0, y: 0, spread: 0 };
    let tap: { x: number; y: number } | null = null;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        last = touchState(e);
        // The viewer fills the window, so page coordinates are view coordinates.
        tap = last.fingers === 1 ? { x: last.x, y: last.y } : null;
      },
      onPanResponderMove: (e) => {
        const now = touchState(e);
        if (tap && (now.fingers > 1 || Math.hypot(now.x - tap.x, now.y - tap.y) > 8)) tap = null;
        // Adding or lifting a finger moves the midpoint; start again from there.
        if (now.fingers === last.fingers && !tap) {
          const [dx, dy] = [now.x - last.x, now.y - last.y];
          if (now.fingers === 1) view.current?.orbit(dx, dy);
          else {
            view.current?.pan(dx / layout.current.height, dy / layout.current.height);
            view.current?.zoom(now.spread / last.spread);
          }
        }
        if (!tap) last = now;
      },
      onPanResponderRelease: () => {
        if (!tap || !view.current) return;
        const { width, height } = layout.current;
        latest.current.onSelect(view.current.pick(tap.x / width, tap.y / height));
      },
    });
  }, []);

  const wheel = Platform.OS === 'web'
    ? { onWheel: (e: { deltaY: number }) => view.current?.zoom(Math.exp(-e.deltaY * 0.001)) }
    : {};

  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        layout.current = e.nativeEvent.layout;
        resize();
      }}
      {...responder.panHandlers}
      {...wheel}
    >
      <GLView style={StyleSheet.absoluteFill} msaaSamples={4} onContextCreate={onContextCreate} />
      {error && <Text style={styles.error}>Không vẽ được cảnh 3D: {error}</Text>}
    </View>
  );
});

const styles = StyleSheet.create({
  error: { position: 'absolute', top: '45%', left: 24, right: 24, color: '#ffb4a8', textAlign: 'center' },
});
