import { Box, useTheme } from '@mui/material';
import { ColorType, createChart, LineSeries, LineStyle } from 'lightweight-charts';
import { useEffect, useRef } from 'react';
import type { Basket } from './api';

/** The basket's unit price against its index. Both start at 100. A day with an unknown value is a gap. */
export function Chart({
  points,
  name,
  indexName,
}: {
  points: Basket['chart'];
  name: string;
  indexName: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const { palette } = useTheme();
  useEffect(() => {
    if (!el.current) return;
    // from the theme: the canvas can't read CSS variables
    const grid = palette.mode === 'dark' ? '#232830' : '#eef1f5';
    const chart = createChart(el.current, {
      layout: {
        background: { type: ColorType.Solid, color: palette.background.paper },
        textColor: palette.text.secondary,
        fontFamily: 'system-ui, sans-serif',
      },
      grid: { vertLines: { color: grid }, horzLines: { color: grid } },
      autoSize: true,
    });
    const line = (key: 'basket' | 'index', color: string, title: string, style: LineStyle) =>
      chart
        .addSeries(LineSeries, {
          color,
          title,
          lineWidth: 2,
          lineStyle: style,
          priceLineVisible: false,
        })
        .setData(
          points.map(p => {
            const value = p[key];
            return value == null ? { time: p.day } : { time: p.day, value };
          })
        );
    line('index', palette.text.secondary, indexName, LineStyle.Dashed);
    line('basket', palette.text.primary, name, LineStyle.Solid);
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [points, name, indexName, palette]);
  return (
    <Box
      ref={el}
      role="img"
      aria-label={`${name} against ${indexName}`}
      sx={{ height: 320, isolation: 'isolate' }}
    />
  );
}
