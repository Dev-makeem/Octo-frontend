import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0a0506",
          color: "#b81f4d",
          fontSize: 110,
          fontWeight: 700,
        }}
      >
        O
      </div>
    ),
    size,
  );
}
