import { NextResponse } from "next/server";
import { auth } from "@/auth";

const PUBLIC_PATHS = ["/login", "/register"];

export default auth((req) => {
  const { pathname } = req.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));

  if (!req.auth && !isPublic) {
    const loginUrl = new URL("/login", req.nextUrl.origin);
    loginUrl.searchParams.set("from", pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (req.auth && isPublic) {
    return NextResponse.redirect(new URL("/app", req.nextUrl.origin));
  }

  const response = NextResponse.next();

  // Remember the last building the user opened, so the generic "Patalpos" /
  // "Rodmenys" sidebar links return to it instead of always defaulting to
  // the first accessible building.
  const buildingMatch = pathname.match(/^\/app\/objects\/([^/]+)\/(rooms|readings)/);
  if (buildingMatch) {
    response.cookies.set("lastBuildingId", buildingMatch[1], {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
      sameSite: "lax",
    });
  }

  return response;
});

export const config = {
  matcher: ["/((?!api/auth|api/health|_next/static|_next/image|favicon.ico).*)"],
};
