import { ImageResponse } from "next/og";

export const alt = "Octo — Stellar-native wallet infrastructure for fintechs";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 80,
          background: "#0a0506",
          color: "#ffffff",
        }}
      >
        <div style={{ fontSize: 120, fontWeight: 700, color: "#b81f4d" }}>Octo</div>
        <div style={{ fontSize: 48, marginTop: 24 }}>
          Stellar-native wallet infrastructure for fintechs
        </div>
      </div>
    ),
    size,
  );
}
