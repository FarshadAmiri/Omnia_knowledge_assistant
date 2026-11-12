"use client";

import { ShieldOff, ShieldCheck } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { UsersTab } from "@/components/admin/users-tab";
import { AuditTab } from "@/components/admin/audit-tab";
import { OrgsTab } from "@/components/admin/orgs-tab";
import { EvaluationsTab } from "@/components/admin/evaluations-tab";
import { useIsActiveAdmin, useIsPlatformAdmin } from "@/stores/auth";
import { cn } from "@/lib/utils";

export default function AdminPage() {
  const isAdmin = useIsActiveAdmin();
  const isPlatformAdmin = useIsPlatformAdmin();

  if (!isAdmin) {
    return (
      <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <PageHeader title="Administration" />
        <EmptyState
          icon={ShieldOff}
          title="Access restricted"
          description="Administration is available to platform admins and organization admins only."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Administration"
        description="Users, audit trail, evaluations, and organization management."
        actions={
          <span
            className={cn(
              "flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium",
              isPlatformAdmin
                ? "bg-violet-500/10 text-violet-600 dark:text-violet-400"
                : "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
            )}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {isPlatformAdmin ? "Platform admin" : "Org admin"}
          </span>
        }
      />
      <Tabs defaultValue="users" className="space-y-1">
        <TabsList>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="evaluations">Evaluations</TabsTrigger>
          <TabsTrigger value="audit">Audit log</TabsTrigger>
          <TabsTrigger value="orgs">Organizations</TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <UsersTab />
        </TabsContent>
        <TabsContent value="evaluations">
          <EvaluationsTab />
        </TabsContent>
        <TabsContent value="audit">
          <AuditTab />
        </TabsContent>
        <TabsContent value="orgs">
          <OrgsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
