import payroll from "../../drizzle/pending/payroll_intake.sql?raw";
import { createPortalDb, ids } from "./employee-portal-db";

/** Wegwerpdatabase met het klaargezette loonbestand bovenop het medewerkersportaal. Alleen verzonnen personen. */
export const createPayrollDb = () => createPortalDb({ migration: payroll });
export const payrollMigration = payroll;
export { ids };
