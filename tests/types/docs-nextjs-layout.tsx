// fallow-ignore-file unused-export
import type { ReactNode } from "react";

import { Providers } from "./docs-nextjs-providers.tsx";

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
