import { createBrowserRouter, Navigate, Outlet } from "react-router-dom";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import UserLayout from "@/layouts/user-layout";
import AgentPage from "@/pages/agent";
import AssetsPage from "@/pages/assets";
import CanvasPage from "@/pages/canvas";
import CanvasProjectPage from "@/pages/canvas/project";
import ChangelogPage from "@/pages/changelog";
import EcomStudioPage from "@/pages/studio";
import HomePage from "@/pages/home";
import NotFound from "@/pages/not-found";

export const router = createBrowserRouter([
 {
 element: (
 <UserLayout>
 <AnalyticsTracker />
 <Outlet />
 </UserLayout>
 ),
 children: [
 { path: "/", element: <HomePage /> },
 { path: "/changelog", element: <ChangelogPage /> },
 { path: "/canvas", element: <CanvasPage /> },
 { path: "/canvas/:id", element: <CanvasProjectPage /> },
 { path: "/image", element: <EcomStudioPage /> },
 { path: "/agent", element: <AgentPage /> },
 { path: "/assets", element: <AssetsPage /> },
 { path: "/prompts", element: <Navigate to="/assets?tab=prompts" replace /> },
 ],
 },
 { path: "*", element: <NotFound /> },
], {
 basename: import.meta.env.BASE_URL,
});
