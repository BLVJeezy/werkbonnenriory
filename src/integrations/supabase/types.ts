export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      activities: {
        Row: {
          created_at: string
          description: string | null
          hourly_rate: number | null
          id: string
          name: string
          no_intervention_fee: number
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string | null
          hourly_rate?: number | null
          id?: string
          name: string
          no_intervention_fee?: number
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          description?: string | null
          hourly_rate?: number | null
          id?: string
          name?: string
          no_intervention_fee?: number
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "activities_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      app_user_connections: {
        Row: {
          connection_key_ciphertext: string
          connector_id: string
          created_at: string
          id: string
          tenant_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          connection_key_ciphertext: string
          connector_id: string
          created_at?: string
          id?: string
          tenant_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          connection_key_ciphertext?: string
          connector_id?: string
          created_at?: string
          id?: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_user_connections_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      appointment_mail_moves: {
        Row: {
          created_at: string
          immutable_message_id: string | null
          last_error: string | null
          lease_until: string | null
          moved_at: string | null
          source_message_id: string
          tenant_id: string | null
          user_id: string | null
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          immutable_message_id?: string | null
          last_error?: string | null
          lease_until?: string | null
          moved_at?: string | null
          source_message_id: string
          tenant_id?: string | null
          user_id?: string | null
          work_order_id: string
        }
        Update: {
          created_at?: string
          immutable_message_id?: string | null
          last_error?: string | null
          lease_until?: string | null
          moved_at?: string | null
          source_message_id?: string
          tenant_id?: string | null
          user_id?: string | null
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_mail_moves_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_mail_moves_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: true
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      appointment_requests: {
        Row: {
          confirmed_at: string | null
          created_at: string
          crew_email: string
          crew_slots: NonNullable<Json>
          crew_token: string
          customer_email: string
          customer_slots: NonNullable<Json>
          customer_token: string
          expires_at: string
          id: string
          instruction: string
          mail_error: string | null
          mail_lock_until: string | null
          mail_pending: string | null
          mail_sent_at: string | null
          proposed_date: string | null
          status: string
          technician_id: string
          tenant_id: string | null
          time_from: string | null
          time_until: string | null
          version: number
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          confirmed_at?: string | null
          created_at?: string
          crew_email: string
          crew_slots?: NonNullable<Json>
          crew_token?: string
          customer_email: string
          customer_slots?: NonNullable<Json>
          customer_token?: string
          expires_at?: string
          id?: string
          instruction: string
          mail_error?: string | null
          mail_lock_until?: string | null
          mail_pending?: string | null
          mail_sent_at?: string | null
          proposed_date?: string | null
          status?: string
          technician_id: string
          tenant_id?: string | null
          time_from?: string | null
          time_until?: string | null
          version?: number
          work_order_id: string
        }
        Update: {
          confirmed_at?: string | null
          created_at?: string
          crew_email?: string
          crew_slots?: NonNullable<Json>
          crew_token?: string
          customer_email?: string
          customer_slots?: NonNullable<Json>
          customer_token?: string
          expires_at?: string
          id?: string
          instruction?: string
          mail_error?: string | null
          mail_lock_until?: string | null
          mail_pending?: string | null
          mail_sent_at?: string | null
          proposed_date?: string | null
          status?: string
          technician_id?: string
          tenant_id?: string | null
          time_from?: string | null
          time_until?: string | null
          version?: number
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_requests_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_requests_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: true
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      branches: {
        Row: {
          active: boolean
          city: string | null
          country: string
          created_at: string
          dutch_billing: boolean
          house_number: string | null
          id: string
          lat: number | null
          lon: number | null
          name: string
          postal_code: string | null
          street: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          city?: string | null
          country?: string
          created_at?: string
          dutch_billing?: boolean
          house_number?: string | null
          id?: string
          lat?: number | null
          lon?: number | null
          name: string
          postal_code?: string | null
          street?: string | null
          tenant_id?: string | null
        }
        Update: {
          active?: boolean
          city?: string | null
          country?: string
          created_at?: string
          dutch_billing?: boolean
          house_number?: string | null
          id?: string
          lat?: number | null
          lon?: number | null
          name?: string
          postal_code?: string | null
          street?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "branches_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      communication_event_audit: {
        Row: {
          action: string
          actor_user_id: string
          created_at: string
          customer_id: string | null
          detail: string | null
          event_id: string | null
          id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_user_id: string
          created_at?: string
          customer_id?: string | null
          detail?: string | null
          event_id?: string | null
          id?: string
          tenant_id: string
        }
        Update: {
          action?: string
          actor_user_id?: string
          created_at?: string
          customer_id?: string | null
          detail?: string | null
          event_id?: string | null
          id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "communication_event_audit_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "customer_communication_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "communication_event_audit_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      communication_sources: {
        Row: {
          account: string
          alert_at: string | null
          alert_code: string | null
          alert_seen_at: string | null
          backfill_authorized_at: string | null
          backfill_authorized_by: string | null
          backfill_done_at: string | null
          backfill_from: string | null
          consecutive_failures: number
          created_at: string
          credential_fingerprint: string | null
          cursor: string | null
          duplicate_count: number
          folder: string
          id: string
          identity_e164: string | null
          identity_method: string | null
          identity_verified_at: string | null
          last_attempt_at: string | null
          last_error_code: string | null
          last_success_at: string | null
          linked_count: number
          next_attempt_at: string | null
          provider: string
          seen_count: number
          skipped_count: number
          tenant_id: string
          verified_at: string | null
          verified_by: string | null
        }
        ComputedFields: never
        Insert: {
          account: string
          alert_at?: string | null
          alert_code?: string | null
          alert_seen_at?: string | null
          backfill_authorized_at?: string | null
          backfill_authorized_by?: string | null
          backfill_done_at?: string | null
          backfill_from?: string | null
          consecutive_failures?: number
          created_at?: string
          credential_fingerprint?: string | null
          cursor?: string | null
          duplicate_count?: number
          folder: string
          id?: string
          identity_e164?: string | null
          identity_method?: string | null
          identity_verified_at?: string | null
          last_attempt_at?: string | null
          last_error_code?: string | null
          last_success_at?: string | null
          linked_count?: number
          next_attempt_at?: string | null
          provider: string
          seen_count?: number
          skipped_count?: number
          tenant_id: string
          verified_at?: string | null
          verified_by?: string | null
        }
        Update: {
          account?: string
          alert_at?: string | null
          alert_code?: string | null
          alert_seen_at?: string | null
          backfill_authorized_at?: string | null
          backfill_authorized_by?: string | null
          backfill_done_at?: string | null
          backfill_from?: string | null
          consecutive_failures?: number
          created_at?: string
          credential_fingerprint?: string | null
          cursor?: string | null
          duplicate_count?: number
          folder?: string
          id?: string
          identity_e164?: string | null
          identity_method?: string | null
          identity_verified_at?: string | null
          last_attempt_at?: string | null
          last_error_code?: string | null
          last_success_at?: string | null
          linked_count?: number
          next_attempt_at?: string | null
          provider?: string
          seen_count?: number
          skipped_count?: number
          tenant_id?: string
          verified_at?: string | null
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "communication_sources_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      communication_sync_settings: {
        Row: {
          mail_allowlist: string[]
          recording_policy_confirmed_at: string | null
          recording_policy_confirmed_by: string | null
          retention_days: number | null
          sync_enabled: boolean
          telavox_line_confirmed_at: string | null
          telavox_line_confirmed_by: string | null
          telavox_line_e164: string | null
          telavox_line_label: string | null
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          mail_allowlist?: string[]
          recording_policy_confirmed_at?: string | null
          recording_policy_confirmed_by?: string | null
          retention_days?: number | null
          sync_enabled?: boolean
          telavox_line_confirmed_at?: string | null
          telavox_line_confirmed_by?: string | null
          telavox_line_e164?: string | null
          telavox_line_label?: string | null
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          mail_allowlist?: string[]
          recording_policy_confirmed_at?: string | null
          recording_policy_confirmed_by?: string | null
          retention_days?: number | null
          sync_enabled?: boolean
          telavox_line_confirmed_at?: string | null
          telavox_line_confirmed_by?: string | null
          telavox_line_e164?: string | null
          telavox_line_label?: string | null
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "communication_sync_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      companies: {
        Row: {
          created_at: string
          enterprise_number: string | null
          id: string
          name: string
          simpla_bound: boolean
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          enterprise_number?: string | null
          id?: string
          name: string
          simpla_bound?: boolean
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          created_at?: string
          enterprise_number?: string | null
          id?: string
          name?: string
          simpla_bound?: boolean
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "companies_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      contract_billing_queue: {
        Row: {
          contract_id: string
          created_at: string
          error: string | null
          invoice_id: string | null
          lease_until: string | null
          status: string
          tenant_id: string | null
          updated_at: string
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          contract_id: string
          created_at?: string
          error?: string | null
          invoice_id?: string | null
          lease_until?: string | null
          status?: string
          tenant_id?: string | null
          updated_at?: string
          work_order_id: string
        }
        Update: {
          contract_id?: string
          created_at?: string
          error?: string | null
          invoice_id?: string | null
          lease_until?: string | null
          status?: string
          tenant_id?: string | null
          updated_at?: string
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "contract_billing_queue_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_billing_queue_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_billing_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contract_billing_queue_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: true
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      contracts: {
        Row: {
          active: boolean
          activity_id: string | null
          billing_enabled: boolean
          billing_enabled_at: string | null
          billing_lines: NonNullable<Json>
          created_at: string
          customer_id: string | null
          customer_name: string
          description: string | null
          end_date: string | null
          id: string
          invoice_amount: number | null
          invoice_every: number
          invoice_unit: string
          name: string
          next_date: string
          next_invoice_date: string | null
          number: string | null
          repeat_every: number
          repeat_ordinal: number | null
          repeat_unit: string
          repeat_weekday: number | null
          scheduling_ready: boolean
          source_data: Json | null
          technician_id: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          activity_id?: string | null
          billing_enabled?: boolean
          billing_enabled_at?: string | null
          billing_lines?: NonNullable<Json>
          created_at?: string
          customer_id?: string | null
          customer_name: string
          description?: string | null
          end_date?: string | null
          id?: string
          invoice_amount?: number | null
          invoice_every?: number
          invoice_unit?: string
          name: string
          next_date: string
          next_invoice_date?: string | null
          number?: string | null
          repeat_every?: number
          repeat_ordinal?: number | null
          repeat_unit?: string
          repeat_weekday?: number | null
          scheduling_ready?: boolean
          source_data?: Json | null
          technician_id?: string | null
          tenant_id?: string | null
        }
        Update: {
          active?: boolean
          activity_id?: string | null
          billing_enabled?: boolean
          billing_enabled_at?: string | null
          billing_lines?: NonNullable<Json>
          created_at?: string
          customer_id?: string | null
          customer_name?: string
          description?: string | null
          end_date?: string | null
          id?: string
          invoice_amount?: number | null
          invoice_every?: number
          invoice_unit?: string
          name?: string
          next_date?: string
          next_invoice_date?: string | null
          number?: string | null
          repeat_every?: number
          repeat_ordinal?: number | null
          repeat_unit?: string
          repeat_weekday?: number | null
          scheduling_ready?: boolean
          source_data?: Json | null
          technician_id?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contracts_activity_id_fkey"
            columns: ["activity_id"]
            isOneToOne: false
            referencedRelation: "activities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contracts_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contracts_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contracts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_note_allocations: {
        Row: {
          allocated_date: string
          allocation_type: string
          amount: number
          bank_tx_id: string | null
          created_at: string
          created_by: string | null
          credit_note_id: string
          fin_invoice_id: string | null
          id: string
          idempotency_key: string
          invoice_id: string | null
          note: string | null
          reversal_reason: string | null
          reversed_at: string | null
          reversed_by: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          allocated_date?: string
          allocation_type: string
          amount: number
          bank_tx_id?: string | null
          created_at?: string
          created_by?: string | null
          credit_note_id: string
          fin_invoice_id?: string | null
          id?: string
          idempotency_key: string
          invoice_id?: string | null
          note?: string | null
          reversal_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          tenant_id?: string | null
        }
        Update: {
          allocated_date?: string
          allocation_type?: string
          amount?: number
          bank_tx_id?: string | null
          created_at?: string
          created_by?: string | null
          credit_note_id?: string
          fin_invoice_id?: string | null
          id?: string
          idempotency_key?: string
          invoice_id?: string | null
          note?: string | null
          reversal_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "credit_note_allocations_bank_tx_id_fkey"
            columns: ["bank_tx_id"]
            isOneToOne: false
            referencedRelation: "fin_bank_tx"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "credit_note_allocations_credit_note_id_fkey"
            columns: ["credit_note_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "credit_note_allocations_fin_invoice_id_fkey"
            columns: ["fin_invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "credit_note_allocations_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "credit_note_allocations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crew_password_invitations: {
        Row: {
          consumed_at: string | null
          created_at: string
          expires_at: string
          technician_id: string
          tenant_id: string | null
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          consumed_at?: string | null
          created_at?: string
          expires_at: string
          technician_id: string
          tenant_id?: string | null
          token_hash: string
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          technician_id?: string
          tenant_id?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "crew_password_invitations_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: true
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_password_invitations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crew_product_access: {
        Row: {
          created_at: string
          product_id: string
          technician_id: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          product_id: string
          technician_id: string
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          product_id?: string
          technician_id?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "crew_product_access_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_product_access_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_product_access_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crew_stock: {
        Row: {
          product_id: string
          quantity: number
          technician_id: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          product_id: string
          quantity?: number
          technician_id: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          product_id?: string
          quantity?: number
          technician_id?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "crew_stock_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_stock_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_stock_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crew_stock_moves: {
        Row: {
          balance_after: number
          created_at: string
          created_by: string | null
          delta: number
          id: string
          kind: string
          material_id: string | null
          note: string | null
          product_id: string
          technician_id: string
          tenant_id: string | null
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          balance_after: number
          created_at?: string
          created_by?: string | null
          delta: number
          id?: string
          kind: string
          material_id?: string | null
          note?: string | null
          product_id: string
          technician_id: string
          tenant_id?: string | null
          work_order_id?: string | null
        }
        Update: {
          balance_after?: number
          created_at?: string
          created_by?: string | null
          delta?: number
          id?: string
          kind?: string
          material_id?: string | null
          note?: string | null
          product_id?: string
          technician_id?: string
          tenant_id?: string | null
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "crew_stock_moves_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_stock_moves_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crew_stock_moves_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_communication_audit: {
        Row: {
          action: string
          actor_user_id: string
          communication_id: string
          created_at: string
          id: string
          new_customer_id: string | null
          new_project_id: string | null
          new_work_order_id: string | null
          previous_customer_id: string | null
          previous_project_id: string | null
          previous_work_order_id: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_user_id: string
          communication_id: string
          created_at?: string
          id?: string
          new_customer_id?: string | null
          new_project_id?: string | null
          new_work_order_id?: string | null
          previous_customer_id?: string | null
          previous_project_id?: string | null
          previous_work_order_id?: string | null
          tenant_id?: string | null
        }
        Update: {
          action?: string
          actor_user_id?: string
          communication_id?: string
          created_at?: string
          id?: string
          new_customer_id?: string | null
          new_project_id?: string | null
          new_work_order_id?: string | null
          previous_customer_id?: string | null
          previous_project_id?: string | null
          previous_work_order_id?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_communication_audit_communication_id_fkey"
            columns: ["communication_id"]
            isOneToOne: false
            referencedRelation: "customer_communications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communication_audit_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_communication_events: {
        Row: {
          counterpart: string
          created_at: string
          customer_id: string
          dedupe_key: string | null
          direction: string
          duration_seconds: number | null
          expires_at: string
          has_attachments: boolean
          id: string
          kind: string
          mapping_id: string | null
          match_source: string
          occurred_at: string
          provider_id: string
          provider_removed_at: string | null
          recording_ref: string | null
          recording_state: string
          source_id: string
          status: string
          subject: string | null
          tenant_id: string
          web_link: string | null
        }
        ComputedFields: never
        Insert: {
          counterpart: string
          created_at?: string
          customer_id: string
          dedupe_key?: string | null
          direction: string
          duration_seconds?: number | null
          expires_at: string
          has_attachments?: boolean
          id?: string
          kind: string
          mapping_id?: string | null
          match_source: string
          occurred_at: string
          provider_id: string
          provider_removed_at?: string | null
          recording_ref?: string | null
          recording_state?: string
          source_id: string
          status: string
          subject?: string | null
          tenant_id: string
          web_link?: string | null
        }
        Update: {
          counterpart?: string
          created_at?: string
          customer_id?: string
          dedupe_key?: string | null
          direction?: string
          duration_seconds?: number | null
          expires_at?: string
          has_attachments?: boolean
          id?: string
          kind?: string
          mapping_id?: string | null
          match_source?: string
          occurred_at?: string
          provider_id?: string
          provider_removed_at?: string | null
          recording_ref?: string | null
          recording_state?: string
          source_id?: string
          status?: string
          subject?: string | null
          tenant_id?: string
          web_link?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_communication_events_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communication_events_mapping_id_fkey"
            columns: ["mapping_id"]
            isOneToOne: false
            referencedRelation: "customer_contact_mappings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communication_events_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "communication_sources"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communication_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_communications: {
        Row: {
          counterpart_phone_e164: string | null
          counterpart_phone_raw: string | null
          created_at: string
          customer_id: string
          direction: string
          duration_seconds: number | null
          external_url: string | null
          id: string
          lawful_basis_confirmed: boolean
          match_status: string
          mime_type: string | null
          notes: string | null
          project_id: string | null
          recorded_at: string | null
          size_bytes: number | null
          storage_path: string | null
          tenant_id: string | null
          updated_at: string
          uploaded_by: string
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          counterpart_phone_e164?: string | null
          counterpart_phone_raw?: string | null
          created_at?: string
          customer_id: string
          direction: string
          duration_seconds?: number | null
          external_url?: string | null
          id?: string
          lawful_basis_confirmed?: boolean
          match_status?: string
          mime_type?: string | null
          notes?: string | null
          project_id?: string | null
          recorded_at?: string | null
          size_bytes?: number | null
          storage_path?: string | null
          tenant_id?: string | null
          updated_at?: string
          uploaded_by: string
          work_order_id?: string | null
        }
        Update: {
          counterpart_phone_e164?: string | null
          counterpart_phone_raw?: string | null
          created_at?: string
          customer_id?: string
          direction?: string
          duration_seconds?: number | null
          external_url?: string | null
          id?: string
          lawful_basis_confirmed?: boolean
          match_status?: string
          mime_type?: string | null
          notes?: string | null
          project_id?: string | null
          recorded_at?: string | null
          size_bytes?: number | null
          storage_path?: string | null
          tenant_id?: string | null
          updated_at?: string
          uploaded_by?: string
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_communications_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communications_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "customer_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_communications_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_contact_mappings: {
        Row: {
          customer_id: string
          ended_reason: string | null
          evidence: string | null
          id: string
          kind: string
          provenance: string
          tenant_id: string
          valid_from: string
          valid_until: string | null
          value: string
          verified_at: string
          verified_by: string
        }
        ComputedFields: never
        Insert: {
          customer_id: string
          ended_reason?: string | null
          evidence?: string | null
          id?: string
          kind: string
          provenance: string
          tenant_id: string
          valid_from: string
          valid_until?: string | null
          value: string
          verified_at?: string
          verified_by: string
        }
        Update: {
          customer_id?: string
          ended_reason?: string | null
          evidence?: string | null
          id?: string
          kind?: string
          provenance?: string
          tenant_id?: string
          valid_from?: string
          valid_until?: string | null
          value?: string
          verified_at?: string
          verified_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_contact_mappings_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_contact_mappings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_ground_plans: {
        Row: {
          background_path: string | null
          created_at: string
          created_by: string | null
          customer_id: string
          drawing_data: NonNullable<Json>
          id: string
          include_in_pdf: boolean
          project_id: string | null
          rendered_path: string
          tenant_id: string | null
          title: string
          updated_at: string
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          background_path?: string | null
          created_at?: string
          created_by?: string | null
          customer_id: string
          drawing_data?: NonNullable<Json>
          id?: string
          include_in_pdf?: boolean
          project_id?: string | null
          rendered_path: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
          work_order_id?: string | null
        }
        Update: {
          background_path?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string
          drawing_data?: NonNullable<Json>
          id?: string
          include_in_pdf?: boolean
          project_id?: string | null
          rendered_path?: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_ground_plans_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_ground_plans_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "customer_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_ground_plans_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_ground_plans_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_portal_accounts: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          customer_id: string
          email: string
          id: string
          last_login_at: string | null
          revoked_at: string | null
          tenant_id: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          customer_id: string
          email: string
          id?: string
          last_login_at?: string | null
          revoked_at?: string | null
          tenant_id?: string | null
          user_id?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          customer_id?: string
          email?: string
          id?: string
          last_login_at?: string | null
          revoked_at?: string | null
          tenant_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_portal_accounts_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_portal_accounts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_portal_invitations: {
        Row: {
          consumed_at: string | null
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          portal_account_id: string
          tenant_id: string | null
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          consumed_at?: string | null
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          portal_account_id: string
          tenant_id?: string | null
          token_hash: string
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          portal_account_id?: string
          tenant_id?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_portal_invitations_portal_account_id_fkey"
            columns: ["portal_account_id"]
            isOneToOne: false
            referencedRelation: "customer_portal_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_portal_invitations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_profile_changes: {
        Row: {
          changed_by_email: string | null
          changes: NonNullable<Json>
          created_at: string
          customer_id: string
          id: string
          source: string
          tenant_id: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          changed_by_email?: string | null
          changes: NonNullable<Json>
          created_at?: string
          customer_id: string
          id?: string
          source?: string
          tenant_id?: string | null
          user_id?: string | null
        }
        Update: {
          changed_by_email?: string | null
          changes?: NonNullable<Json>
          created_at?: string
          customer_id?: string
          id?: string
          source?: string
          tenant_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_profile_changes_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_profile_changes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_projects: {
        Row: {
          city: string | null
          created_at: string
          customer_id: string
          description: string | null
          house_number: string | null
          id: string
          import_key: string
          name: string
          number: string | null
          postal_code: string | null
          reference: string | null
          status: string | null
          street: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          city?: string | null
          created_at?: string
          customer_id: string
          description?: string | null
          house_number?: string | null
          id?: string
          import_key: string
          name: string
          number?: string | null
          postal_code?: string | null
          reference?: string | null
          status?: string | null
          street?: string | null
          tenant_id?: string | null
        }
        Update: {
          city?: string | null
          created_at?: string
          customer_id?: string
          description?: string | null
          house_number?: string | null
          id?: string
          import_key?: string
          name?: string
          number?: string | null
          postal_code?: string | null
          reference?: string | null
          status?: string | null
          street?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_projects_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_projects_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_sectors: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          name: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          name: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          name?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_sectors_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_videos: {
        Row: {
          created_at: string
          customer_id: string | null
          id: string
          path: string
          tenant_id: string | null
          title: string
          token: string
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id?: string | null
          id?: string
          path: string
          tenant_id?: string | null
          title?: string
          token: string
          work_order_id?: string | null
        }
        Update: {
          created_at?: string
          customer_id?: string | null
          id?: string
          path?: string
          tenant_id?: string | null
          title?: string
          token?: string
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_videos_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_videos_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_videos_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          billing_email: string | null
          branch_id: string | null
          branch_manual: boolean
          city: string | null
          contacts: NonNullable<Json>
          created_at: string
          customer_category: string | null
          customer_number: string | null
          customer_numbers: string[]
          default_vat_rate: number | null
          email: string | null
          house_number: string | null
          id: string
          identity_key: string | null
          match_key: string | null
          name: string
          phone: string | null
          postal_code: string | null
          project_name: string | null
          sector_id: string | null
          street: string | null
          syndicus: string | null
          syndicus_billing_email: string | null
          syndicus_city: string | null
          syndicus_company: string | null
          syndicus_contact: string | null
          syndicus_email: string | null
          syndicus_house_number: string | null
          syndicus_id: string | null
          syndicus_phone: string | null
          syndicus_postal_code: string | null
          syndicus_street: string | null
          syndicus_vat_number: string | null
          tenant_id: string | null
          vat_number: string | null
          vme_syndicus_pending: boolean
          vrij_beroep: boolean
        }
        ComputedFields: never
        Insert: {
          billing_email?: string | null
          branch_id?: string | null
          branch_manual?: boolean
          city?: string | null
          contacts?: NonNullable<Json>
          created_at?: string
          customer_category?: string | null
          customer_number?: string | null
          customer_numbers?: string[]
          default_vat_rate?: number | null
          email?: string | null
          house_number?: string | null
          id?: string
          identity_key?: never
          match_key?: never
          name: string
          phone?: string | null
          postal_code?: string | null
          project_name?: string | null
          sector_id?: string | null
          street?: string | null
          syndicus?: string | null
          syndicus_billing_email?: string | null
          syndicus_city?: string | null
          syndicus_company?: string | null
          syndicus_contact?: string | null
          syndicus_email?: string | null
          syndicus_house_number?: string | null
          syndicus_id?: string | null
          syndicus_phone?: string | null
          syndicus_postal_code?: string | null
          syndicus_street?: string | null
          syndicus_vat_number?: string | null
          tenant_id?: string | null
          vat_number?: string | null
          vme_syndicus_pending?: boolean
          vrij_beroep?: boolean
        }
        Update: {
          billing_email?: string | null
          branch_id?: string | null
          branch_manual?: boolean
          city?: string | null
          contacts?: NonNullable<Json>
          created_at?: string
          customer_category?: string | null
          customer_number?: string | null
          customer_numbers?: string[]
          default_vat_rate?: number | null
          email?: string | null
          house_number?: string | null
          id?: string
          identity_key?: never
          match_key?: never
          name?: string
          phone?: string | null
          postal_code?: string | null
          project_name?: string | null
          sector_id?: string | null
          street?: string | null
          syndicus?: string | null
          syndicus_billing_email?: string | null
          syndicus_city?: string | null
          syndicus_company?: string | null
          syndicus_contact?: string | null
          syndicus_email?: string | null
          syndicus_house_number?: string | null
          syndicus_id?: string | null
          syndicus_phone?: string | null
          syndicus_postal_code?: string | null
          syndicus_street?: string | null
          syndicus_vat_number?: string | null
          tenant_id?: string | null
          vat_number?: string | null
          vme_syndicus_pending?: boolean
          vrij_beroep?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "customers_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_sector_id_fkey"
            columns: ["sector_id"]
            isOneToOne: false
            referencedRelation: "customer_sectors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_syndicus_id_fkey"
            columns: ["syndicus_id"]
            isOneToOne: false
            referencedRelation: "syndici"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      delivery_rounds: {
        Row: {
          admin_user_id: string | null
          created_at: string
          created_by: string | null
          employee_id: string | null
          id: string
          name: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          admin_user_id?: string | null
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          id?: string
          name: string
          tenant_id: string
        }
        Update: {
          admin_user_id?: string | null
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          id?: string
          name?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "delivery_rounds_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_rounds_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      delivery_stops: {
        Row: {
          city: string | null
          contact_person: string | null
          created_at: string
          customer_id: string | null
          customer_name: string
          delivery_city: string | null
          delivery_house_number: string | null
          delivery_postal_code: string | null
          delivery_street: string | null
          done_at: string | null
          done_by: string | null
          house_number: string | null
          id: string
          note: string | null
          position: number | null
          postal_code: string | null
          reorder_hint: boolean
          round_id: string
          status: string
          street: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          city?: string | null
          contact_person?: string | null
          created_at?: string
          customer_id?: string | null
          customer_name: string
          delivery_city?: string | null
          delivery_house_number?: string | null
          delivery_postal_code?: string | null
          delivery_street?: string | null
          done_at?: string | null
          done_by?: string | null
          house_number?: string | null
          id?: string
          note?: string | null
          position?: number | null
          postal_code?: string | null
          reorder_hint?: boolean
          round_id: string
          status?: string
          street?: string | null
          tenant_id: string
        }
        Update: {
          city?: string | null
          contact_person?: string | null
          created_at?: string
          customer_id?: string | null
          customer_name?: string
          delivery_city?: string | null
          delivery_house_number?: string | null
          delivery_postal_code?: string | null
          delivery_street?: string | null
          done_at?: string | null
          done_by?: string | null
          house_number?: string | null
          id?: string
          note?: string | null
          position?: number | null
          postal_code?: string | null
          reorder_hint?: boolean
          round_id?: string
          status?: string
          street?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "delivery_stops_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_stops_round_id_fkey"
            columns: ["round_id"]
            isOneToOne: false
            referencedRelation: "delivery_rounds"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "delivery_stops_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      document_deliveries: {
        Row: {
          created_at: string
          document_id: string
          document_type: string
          expires_at: string
          id: string
          label: string
          pdf_base64: string
          recipient: string
          sent_at: string | null
          status: string
          tenant_id: string | null
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_id: string
          document_type: string
          expires_at?: string
          id?: string
          label: string
          pdf_base64: string
          recipient: string
          sent_at?: string | null
          status?: string
          tenant_id?: string | null
          token_hash: string
        }
        Update: {
          created_at?: string
          document_id?: string
          document_type?: string
          expires_at?: string
          id?: string
          label?: string
          pdf_base64?: string
          recipient?: string
          sent_at?: string | null
          status?: string
          tenant_id?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_deliveries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      document_open_events: {
        Row: {
          delivery_id: string
          id: string
          opened_at: string
          source: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          delivery_id: string
          id?: string
          opened_at?: string
          source?: string
          tenant_id?: string | null
        }
        Update: {
          delivery_id?: string
          id?: string
          opened_at?: string
          source?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_open_events_delivery_id_fkey"
            columns: ["delivery_id"]
            isOneToOne: false
            referencedRelation: "document_deliveries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_open_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_accounts: {
        Row: {
          active: boolean
          company_id: string
          created_at: string
          id: string
          name: string
          number: string
          source: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          company_id: string
          created_at?: string
          id?: string
          name: string
          number: string
          source?: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          active?: boolean
          company_id?: string
          created_at?: string
          id?: string
          name?: string
          number?: string
          source?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_accounts_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_accounts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_audit: {
        Row: {
          action: string
          company_id: string | null
          created_at: string
          detail: Json | null
          entity: string
          entity_id: string | null
          id: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          company_id?: string | null
          created_at?: string
          detail?: Json | null
          entity: string
          entity_id?: string | null
          id?: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          action?: string
          company_id?: string | null
          created_at?: string
          detail?: Json | null
          entity?: string
          entity_id?: string | null
          id?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_audit_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_bank_allocations: {
        Row: {
          amount: number
          company_id: string
          entry_id: string | null
          id: string
          invoice_id: string | null
          mode: string | null
          purchase_invoice_id: string | null
          tenant_id: string | null
          transaction_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          company_id: string
          entry_id?: string | null
          id?: string
          invoice_id?: string | null
          mode?: string | null
          purchase_invoice_id?: string | null
          tenant_id?: string | null
          transaction_id: string
          user_id: string
        }
        Update: {
          amount?: number
          company_id?: string
          entry_id?: string | null
          id?: string
          invoice_id?: string | null
          mode?: string | null
          purchase_invoice_id?: string | null
          tenant_id?: string | null
          transaction_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_bank_allocations_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_allocations_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "fin_journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_allocations_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_allocations_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_allocations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_allocations_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "fin_bank_tx"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_bank_tx: {
        Row: {
          amount: number
          bank_account: string | null
          company_id: string
          counterparty: string | null
          counterparty_account: string | null
          created_at: string
          dedupe_key: string
          description: string | null
          entry_id: string | null
          id: string
          matched_invoice_id: string | null
          matched_purchase_invoice_id: string | null
          review_only: boolean
          tenant_id: string | null
          tx_date: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          bank_account?: string | null
          company_id: string
          counterparty?: string | null
          counterparty_account?: string | null
          created_at?: string
          dedupe_key: string
          description?: string | null
          entry_id?: string | null
          id?: string
          matched_invoice_id?: string | null
          matched_purchase_invoice_id?: string | null
          review_only?: boolean
          tenant_id?: string | null
          tx_date: string
          user_id?: string
        }
        Update: {
          amount?: number
          bank_account?: string | null
          company_id?: string
          counterparty?: string | null
          counterparty_account?: string | null
          created_at?: string
          dedupe_key?: string
          description?: string | null
          entry_id?: string | null
          id?: string
          matched_invoice_id?: string | null
          matched_purchase_invoice_id?: string | null
          review_only?: boolean
          tenant_id?: string | null
          tx_date?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_bank_tx_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_tx_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "fin_journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_tx_matched_invoice_id_fkey"
            columns: ["matched_invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_tx_matched_purchase_invoice_id_fkey"
            columns: ["matched_purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_bank_tx_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_budgets: {
        Row: {
          amount: number
          category: string
          company_id: string
          id: string
          month: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          category: string
          company_id: string
          id?: string
          month: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          amount?: number
          category?: string
          company_id?: string
          id?: string
          month?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_budgets_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_budgets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_competitor_metrics: {
        Row: {
          competitor_id: string
          employees: number | null
          equity: number | null
          fiscal_year: number
          gross_margin: number | null
          id: string
          profit: number | null
          retrieved_at: string
          revenue: number | null
          scope: string
          source: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          competitor_id: string
          employees?: number | null
          equity?: number | null
          fiscal_year: number
          gross_margin?: number | null
          id?: string
          profit?: number | null
          retrieved_at: string
          revenue?: number | null
          scope?: string
          source: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          competitor_id?: string
          employees?: number | null
          equity?: number | null
          fiscal_year?: number
          gross_margin?: number | null
          id?: string
          profit?: number | null
          retrieved_at?: string
          revenue?: number | null
          scope?: string
          source?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_competitor_metrics_competitor_id_fkey"
            columns: ["competitor_id"]
            isOneToOne: false
            referencedRelation: "fin_competitors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_competitor_metrics_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_competitors: {
        Row: {
          created_at: string
          enterprise_number: string | null
          id: string
          identity_confirmed: boolean
          is_own: boolean
          name: string
          note: string | null
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          enterprise_number?: string | null
          id?: string
          identity_confirmed?: boolean
          is_own?: boolean
          name: string
          note?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          created_at?: string
          enterprise_number?: string | null
          id?: string
          identity_confirmed?: boolean
          is_own?: boolean
          name?: string
          note?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_competitors_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_customer_overpayments: {
        Row: {
          account: string
          amount: number
          company_id: string
          created_at: string
          entry_id: string
          fee: number
          gross: number
          id: string
          invoice_id: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          tenant_id: string
          transaction_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account: string
          amount: number
          company_id: string
          created_at?: string
          entry_id: string
          fee: number
          gross: number
          id?: string
          invoice_id: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          tenant_id: string
          transaction_id: string
          user_id: string
        }
        Update: {
          account?: string
          amount?: number
          company_id?: string
          created_at?: string
          entry_id?: string
          fee?: number
          gross?: number
          id?: string
          invoice_id?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          tenant_id?: string
          transaction_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_customer_overpayments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_customer_overpayments_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: true
            referencedRelation: "fin_journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_customer_overpayments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_customer_overpayments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_customer_overpayments_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: true
            referencedRelation: "fin_bank_tx"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_entries: {
        Row: {
          account: string | null
          amount: number
          category: string
          company_id: string
          created_at: string
          dedupe_key: string
          description: string | null
          id: string
          kind: string
          level: string
          month: string
          source: string
          source_ref: string | null
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account?: string | null
          amount: number
          category?: string
          company_id: string
          created_at?: string
          dedupe_key: string
          description?: string | null
          id?: string
          kind: string
          level?: string
          month: string
          source?: string
          source_ref?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          account?: string | null
          amount?: number
          category?: string
          company_id?: string
          created_at?: string
          dedupe_key?: string
          description?: string | null
          id?: string
          kind?: string
          level?: string
          month?: string
          source?: string
          source_ref?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_entries_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_investments: {
        Row: {
          capitalizable_amount: number | null
          company_id: string
          created_at: string
          disposal_date: string | null
          id: string
          invoice_line_id: string | null
          is_land: boolean
          method: string
          name: string
          opening_accumulated: number
          opening_cutoff: string | null
          purchase_amount: number | null
          purchase_invoice_id: string | null
          purchase_line_index: number | null
          residual_value: number
          start_date: string | null
          tenant_id: string | null
          useful_life_months: number | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          capitalizable_amount?: number | null
          company_id: string
          created_at?: string
          disposal_date?: string | null
          id?: string
          invoice_line_id?: string | null
          is_land?: boolean
          method?: string
          name: string
          opening_accumulated?: number
          opening_cutoff?: string | null
          purchase_amount?: number | null
          purchase_invoice_id?: string | null
          purchase_line_index?: number | null
          residual_value?: number
          start_date?: string | null
          tenant_id?: string | null
          useful_life_months?: number | null
          user_id?: string
        }
        Update: {
          capitalizable_amount?: number | null
          company_id?: string
          created_at?: string
          disposal_date?: string | null
          id?: string
          invoice_line_id?: string | null
          is_land?: boolean
          method?: string
          name?: string
          opening_accumulated?: number
          opening_cutoff?: string | null
          purchase_amount?: number | null
          purchase_invoice_id?: string | null
          purchase_line_index?: number | null
          residual_value?: number
          start_date?: string | null
          tenant_id?: string | null
          useful_life_months?: number | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_investments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_investments_invoice_line_id_fkey"
            columns: ["invoice_line_id"]
            isOneToOne: false
            referencedRelation: "fin_invoice_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_investments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_invoice_lines: {
        Row: {
          account: string | null
          category: string | null
          company_id: string | null
          confidence: number | null
          description: string | null
          ex_vat: number
          id: string
          invoice_id: string
          is_investment: boolean
          suggestion_rule_id: string | null
          tenant_id: string | null
          user_id: string
          vat: number
          vat_rate: number | null
        }
        ComputedFields: never
        Insert: {
          account?: string | null
          category?: string | null
          company_id?: string | null
          confidence?: number | null
          description?: string | null
          ex_vat?: number
          id?: string
          invoice_id: string
          is_investment?: boolean
          suggestion_rule_id?: string | null
          tenant_id?: string | null
          user_id?: string
          vat?: number
          vat_rate?: number | null
        }
        Update: {
          account?: string | null
          category?: string | null
          company_id?: string | null
          confidence?: number | null
          description?: string | null
          ex_vat?: number
          id?: string
          invoice_id?: string
          is_investment?: boolean
          suggestion_rule_id?: string | null
          tenant_id?: string | null
          user_id?: string
          vat?: number
          vat_rate?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_invoice_lines_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_invoice_lines_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_invoices: {
        Row: {
          bank_ref: string | null
          company_id: string
          counterparty: string | null
          created_at: string
          direction: string
          doc_type: string
          due_date: string | null
          id: string
          invoice_date: string | null
          number: string | null
          original_invoice_id: string | null
          paid_amount: number
          paid_at: string | null
          review_status: string
          source: string
          source_ref: string | null
          status: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bank_ref?: string | null
          company_id: string
          counterparty?: string | null
          created_at?: string
          direction: string
          doc_type?: string
          due_date?: string | null
          id?: string
          invoice_date?: string | null
          number?: string | null
          original_invoice_id?: string | null
          paid_amount?: number
          paid_at?: string | null
          review_status?: string
          source?: string
          source_ref?: string | null
          status?: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          bank_ref?: string | null
          company_id?: string
          counterparty?: string | null
          created_at?: string
          direction?: string
          doc_type?: string
          due_date?: string | null
          id?: string
          invoice_date?: string | null
          number?: string | null
          original_invoice_id?: string | null
          paid_amount?: number
          paid_at?: string | null
          review_status?: string
          source?: string
          source_ref?: string | null
          status?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_invoices_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_invoices_original_invoice_id_fkey"
            columns: ["original_invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_invoices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_journal_entries: {
        Row: {
          company_id: string
          created_at: string
          description: string | null
          entry_date: string
          id: string
          journal: string
          reference: string | null
          source: string
          source_ref: string | null
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          description?: string | null
          entry_date: string
          id?: string
          journal: string
          reference?: string | null
          source: string
          source_ref?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          description?: string | null
          entry_date?: string
          id?: string
          journal?: string
          reference?: string | null
          source?: string
          source_ref?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_journal_entries_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_journal_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_journal_lines: {
        Row: {
          account: string
          company_id: string
          credit: number
          debit: number
          description: string | null
          entry_id: string
          id: string
          tenant_id: string | null
          user_id: string
          vat_grid: string | null
        }
        ComputedFields: never
        Insert: {
          account: string
          company_id: string
          credit?: number
          debit?: number
          description?: string | null
          entry_id: string
          id?: string
          tenant_id?: string | null
          user_id?: string
          vat_grid?: string | null
        }
        Update: {
          account?: string
          company_id?: string
          credit?: number
          debit?: number
          description?: string | null
          entry_id?: string
          id?: string
          tenant_id?: string | null
          user_id?: string
          vat_grid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fin_journal_lines_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_journal_lines_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "fin_journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_journal_lines_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_leases: {
        Row: {
          annual_rate: number | null
          company_id: string
          created_at: string
          id: string
          kind: string
          monthly_amount: number | null
          months: number
          name: string
          object: string | null
          principal: number | null
          purchase_option: number
          start_date: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          annual_rate?: number | null
          company_id: string
          created_at?: string
          id?: string
          kind: string
          monthly_amount?: number | null
          months: number
          name: string
          object?: string | null
          principal?: number | null
          purchase_option?: number
          start_date: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          annual_rate?: number | null
          company_id?: string
          created_at?: string
          id?: string
          kind?: string
          monthly_amount?: number | null
          months?: number
          name?: string
          object?: string | null
          principal?: number | null
          purchase_option?: number
          start_date?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_leases_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_leases_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_loan_schedule: {
        Row: {
          capital: number
          company_id: string
          created_at: string
          credit_account: string | null
          debit_account: string
          due_date: string
          id: string
          interest: number
          kind: string
          loan_key: string
          loan_name: string
          reference: string | null
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          capital?: number
          company_id: string
          created_at?: string
          credit_account?: string | null
          debit_account: string
          due_date: string
          id?: string
          interest?: number
          kind: string
          loan_key: string
          loan_name: string
          reference?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          capital?: number
          company_id?: string
          created_at?: string
          credit_account?: string | null
          debit_account?: string
          due_date?: string
          id?: string
          interest?: number
          kind?: string
          loan_key?: string
          loan_name?: string
          reference?: string | null
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_loan_schedule_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_loan_schedule_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_loans: {
        Row: {
          account_long: string | null
          account_short: string | null
          annual_rate: number
          company_id: string
          created_at: string
          credit_number: string | null
          id: string
          months: number
          name: string
          principal: number
          purchase_invoice_id: string | null
          schedule_path: string | null
          start_date: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_long?: string | null
          account_short?: string | null
          annual_rate: number
          company_id: string
          created_at?: string
          credit_number?: string | null
          id?: string
          months: number
          name: string
          principal: number
          purchase_invoice_id?: string | null
          schedule_path?: string | null
          start_date: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          account_long?: string | null
          account_short?: string | null
          annual_rate?: number
          company_id?: string
          created_at?: string
          credit_number?: string | null
          id?: string
          months?: number
          name?: string
          principal?: number
          purchase_invoice_id?: string | null
          schedule_path?: string | null
          start_date?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_loans_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_loans_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_months: {
        Row: {
          bank_complete: boolean
          company_id: string
          costs_complete: boolean
          id: string
          month: string
          note: string | null
          revenue_complete: boolean
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bank_complete?: boolean
          company_id: string
          costs_complete?: boolean
          id?: string
          month: string
          note?: string | null
          revenue_complete?: boolean
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          bank_complete?: boolean
          company_id?: string
          costs_complete?: boolean
          id?: string
          month?: string
          note?: string | null
          revenue_complete?: boolean
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_months_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_months_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_payment_differences: {
        Row: {
          account: string
          amount: number
          company_id: string
          created_at: string
          entry_id: string
          id: string
          invoice_id: string
          tenant_id: string
          transaction_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account: string
          amount: number
          company_id: string
          created_at?: string
          entry_id: string
          id?: string
          invoice_id: string
          tenant_id: string
          transaction_id?: string | null
          user_id: string
        }
        Update: {
          account?: string
          amount?: number
          company_id?: string
          created_at?: string
          entry_id?: string
          id?: string
          invoice_id?: string
          tenant_id?: string
          transaction_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_payment_differences_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_payment_differences_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: true
            referencedRelation: "fin_journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_payment_differences_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_payment_differences_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_payment_differences_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "fin_bank_tx"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_receipt_reviews: {
        Row: {
          bank_open: number
          company_id: string
          created_at: string
          disputed: number
          fee: number
          gross: number
          id: string
          invoice_id: string
          linked: number
          note: string
          release_note: string | null
          released_at: string | null
          released_by: string | null
          tenant_id: string
          transaction_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bank_open: number
          company_id: string
          created_at?: string
          disputed: number
          fee: number
          gross: number
          id?: string
          invoice_id: string
          linked: number
          note: string
          release_note?: string | null
          released_at?: string | null
          released_by?: string | null
          tenant_id: string
          transaction_id: string
          user_id: string
        }
        Update: {
          bank_open?: number
          company_id?: string
          created_at?: string
          disputed?: number
          fee?: number
          gross?: number
          id?: string
          invoice_id?: string
          linked?: number
          note?: string
          release_note?: string | null
          released_at?: string | null
          released_by?: string | null
          tenant_id?: string
          transaction_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_receipt_reviews_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_receipt_reviews_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_receipt_reviews_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_receipt_reviews_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "fin_bank_tx"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_recurring: {
        Row: {
          active: boolean
          amount: number
          company_id: string
          created_at: string
          credit_account: string
          day_of_month: number
          debit_account: string
          description: string
          end_month: string | null
          id: string
          journal: string
          start_month: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          amount: number
          company_id: string
          created_at?: string
          credit_account: string
          day_of_month?: number
          debit_account: string
          description: string
          end_month?: string | null
          id?: string
          journal?: string
          start_month: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          active?: boolean
          amount?: number
          company_id?: string
          created_at?: string
          credit_account?: string
          day_of_month?: number
          debit_account?: string
          description?: string
          end_month?: string | null
          id?: string
          journal?: string
          start_month?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_recurring_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_recurring_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_rules: {
        Row: {
          account: string
          category: string
          company_id: string
          enabled: boolean
          hits: number
          id: string
          keyword: string
          scope: string
          supplier_key: string
          tenant_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account: string
          category: string
          company_id: string
          enabled?: boolean
          hits?: number
          id?: string
          keyword?: string
          scope?: string
          supplier_key: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Update: {
          account?: string
          category?: string
          company_id?: string
          enabled?: boolean
          hits?: number
          id?: string
          keyword?: string
          scope?: string
          supplier_key?: string
          tenant_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_rules_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_supplier_imports: {
        Row: {
          bill_date: string | null
          bill_number: string | null
          id: string
          simpla_id: string
          supplier_name: string | null
          tenant_id: string | null
          total_ex_vat: number
          total_inc_vat: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bill_date?: string | null
          bill_number?: string | null
          id?: string
          simpla_id: string
          supplier_name?: string | null
          tenant_id?: string | null
          total_ex_vat?: number
          total_inc_vat?: number
          user_id?: string
        }
        Update: {
          bill_date?: string | null
          bill_number?: string | null
          id?: string
          simpla_id?: string
          supplier_name?: string | null
          tenant_id?: string | null
          total_ex_vat?: number
          total_inc_vat?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_supplier_imports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_sync_status: {
        Row: {
          company_id: string
          id: string
          last_error: string | null
          last_error_at: string | null
          last_success_at: string | null
          source: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          id?: string
          last_error?: string | null
          last_error_at?: string | null
          last_success_at?: string | null
          source: string
          tenant_id?: string | null
          user_id?: string
        }
        Update: {
          company_id?: string
          id?: string
          last_error?: string | null
          last_error_at?: string | null
          last_success_at?: string | null
          source?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_sync_status_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_sync_status_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fin_tasks: {
        Row: {
          body_text: string | null
          created_at: string
          due_date: string | null
          finance_company_id: string
          finance_event_key: string
          id: string
          priority: string
          status: string
          tenant_id: string | null
          title: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body_text?: string | null
          created_at?: string
          due_date?: string | null
          finance_company_id: string
          finance_event_key: string
          id?: string
          priority?: string
          status?: string
          tenant_id?: string | null
          title: string
          user_id?: string
        }
        Update: {
          body_text?: string | null
          created_at?: string
          due_date?: string | null
          finance_company_id?: string
          finance_event_key?: string
          id?: string
          priority?: string
          status?: string
          tenant_id?: string | null
          title?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fin_tasks_finance_company_id_fkey"
            columns: ["finance_company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fin_tasks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      intervention_geocode_budget: {
        Row: {
          day: string
          id: number
          next_at: string
          tenant_id: string | null
          used: number
        }
        ComputedFields: never
        Insert: {
          day?: string
          id: number
          next_at?: string
          tenant_id?: string | null
          used?: number
        }
        Update: {
          day?: string
          id?: number
          next_at?: string
          tenant_id?: string | null
          used?: number
        }
        Relationships: [
          {
            foreignKeyName: "intervention_geocode_budget_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      intervention_locations: {
        Row: {
          address: string
          address_key: string
          error: string | null
          lat: number | null
          lease_until: string | null
          lon: number | null
          source: string | null
          state: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          address: string
          address_key: string
          error?: string | null
          lat?: number | null
          lease_until?: string | null
          lon?: number | null
          source?: string | null
          state?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          address?: string
          address_key?: string
          error?: string | null
          lat?: number | null
          lease_until?: string | null
          lon?: number | null
          source?: string | null
          state?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "intervention_locations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      intervention_source_snapshots: {
        Row: {
          fetched_at: string
          rows: NonNullable<Json>
          source: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          fetched_at?: string
          rows: NonNullable<Json>
          source: string
          tenant_id?: string | null
        }
        Update: {
          fetched_at?: string
          rows?: NonNullable<Json>
          source?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "intervention_source_snapshots_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_reminders: {
        Row: {
          created_at: string
          created_by: string
          document: NonNullable<Json>
          error: string | null
          id: string
          invoice_id: string
          recipient: string
          sent_at: string | null
          stage: number
          status: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          document: NonNullable<Json>
          error?: string | null
          id?: string
          invoice_id: string
          recipient: string
          sent_at?: string | null
          stage: number
          status?: string
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          document?: NonNullable<Json>
          error?: string | null
          id?: string
          invoice_id?: string
          recipient?: string
          sent_at?: string | null
          stage?: number
          status?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_reminders_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_reminders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          accountant_sent_at: string | null
          auto_send_started_at: string | null
          contract_id: string | null
          contract_reference: string | null
          created_at: string
          credit_for: string | null
          credit_for_fin_invoice_id: string | null
          credit_origin_date: string | null
          credit_origin_number: string | null
          customer: NonNullable<Json>
          delivery_lock_until: string | null
          due_date: string
          extra_work_order_ids: string[]
          id: string
          issue_date: string
          issue_review: string | null
          issue_review_at: string | null
          issue_review_by: string | null
          issue_review_note: string | null
          kind: string
          lines: NonNullable<Json>
          net: number
          note: string | null
          number: string
          okioki_sent_at: string | null
          paid_amount: number
          paid_at: string | null
          pdf_sent_at: string | null
          peppol_sent_at: string | null
          post_error: string | null
          post_reference: string | null
          post_requested_at: string | null
          post_sent_at: string | null
          send_error: string | null
          sent_at: string | null
          sent_to: string | null
          sent_via: string | null
          service_dates: Json | null
          service_end: string | null
          service_start: string | null
          status: string
          tenant_id: string | null
          total: number
          updated_at: string
          vat: number
          vat_rate: number
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          accountant_sent_at?: string | null
          auto_send_started_at?: string | null
          contract_id?: string | null
          contract_reference?: string | null
          created_at?: string
          credit_for?: string | null
          credit_for_fin_invoice_id?: string | null
          credit_origin_date?: string | null
          credit_origin_number?: string | null
          customer: NonNullable<Json>
          delivery_lock_until?: string | null
          due_date: string
          extra_work_order_ids?: string[]
          id?: string
          issue_date?: string
          issue_review?: string | null
          issue_review_at?: string | null
          issue_review_by?: string | null
          issue_review_note?: string | null
          kind?: string
          lines: NonNullable<Json>
          net: number
          note?: string | null
          number: string
          okioki_sent_at?: string | null
          paid_amount?: number
          paid_at?: string | null
          pdf_sent_at?: string | null
          peppol_sent_at?: string | null
          post_error?: string | null
          post_reference?: string | null
          post_requested_at?: string | null
          post_sent_at?: string | null
          send_error?: string | null
          sent_at?: string | null
          sent_to?: string | null
          sent_via?: string | null
          service_dates?: Json | null
          service_end?: string | null
          service_start?: string | null
          status?: string
          tenant_id?: string | null
          total: number
          updated_at?: string
          vat: number
          vat_rate: number
          work_order_id?: string | null
        }
        Update: {
          accountant_sent_at?: string | null
          auto_send_started_at?: string | null
          contract_id?: string | null
          contract_reference?: string | null
          created_at?: string
          credit_for?: string | null
          credit_for_fin_invoice_id?: string | null
          credit_origin_date?: string | null
          credit_origin_number?: string | null
          customer?: NonNullable<Json>
          delivery_lock_until?: string | null
          due_date?: string
          extra_work_order_ids?: string[]
          id?: string
          issue_date?: string
          issue_review?: string | null
          issue_review_at?: string | null
          issue_review_by?: string | null
          issue_review_note?: string | null
          kind?: string
          lines?: NonNullable<Json>
          net?: number
          note?: string | null
          number?: string
          okioki_sent_at?: string | null
          paid_amount?: number
          paid_at?: string | null
          pdf_sent_at?: string | null
          peppol_sent_at?: string | null
          post_error?: string | null
          post_reference?: string | null
          post_requested_at?: string | null
          post_sent_at?: string | null
          send_error?: string | null
          sent_at?: string | null
          sent_to?: string | null
          sent_via?: string | null
          service_dates?: Json | null
          service_end?: string | null
          service_start?: string | null
          status?: string
          tenant_id?: string | null
          total?: number
          updated_at?: string
          vat?: number
          vat_rate?: number
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoices_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_credit_for_fin_invoice_id_fkey"
            columns: ["credit_for_fin_invoice_id"]
            isOneToOne: false
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      materials: {
        Row: {
          created_at: string
          from_crew_stock: boolean
          id: string
          name: string
          product_id: string | null
          quantity: number
          stock_technician_id: string | null
          tenant_id: string | null
          unit: string
          unit_price: number
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          from_crew_stock?: boolean
          id?: string
          name: string
          product_id?: string | null
          quantity?: number
          stock_technician_id?: string | null
          tenant_id?: string | null
          unit?: string
          unit_price?: number
          work_order_id: string
        }
        Update: {
          created_at?: string
          from_crew_stock?: boolean
          id?: string
          name?: string
          product_id?: string | null
          quantity?: number
          stock_technician_id?: string | null
          tenant_id?: string | null
          unit?: string
          unit_price?: number
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "materials_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "materials_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "materials_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      newsletter_campaigns: {
        Row: {
          body: string
          created_at: string
          created_by: string
          id: string
          image_url: string | null
          name: string
          status: string
          subject: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          created_by: string
          id?: string
          image_url?: string | null
          name: string
          status?: string
          subject: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          body?: string
          created_at?: string
          created_by?: string
          id?: string
          image_url?: string | null
          name?: string
          status?: string
          subject?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "newsletter_campaigns_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      newsletter_consent_events: {
        Row: {
          actor_id: string | null
          created_at: string
          customer_id: string | null
          email: string
          evidence: string
          id: string
          status: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          created_at?: string
          customer_id?: string | null
          email: string
          evidence: string
          id?: string
          status: string
          tenant_id?: string | null
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          customer_id?: string | null
          email?: string
          evidence?: string
          id?: string
          status?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "newsletter_consent_events_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "newsletter_consent_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      newsletter_consents: {
        Row: {
          consent_at: string | null
          customer_id: string
          email: string
          evidence: string
          status: string
          tenant_id: string | null
          unsubscribe_hash: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          consent_at?: string | null
          customer_id: string
          email: string
          evidence?: string
          status: string
          tenant_id?: string | null
          unsubscribe_hash: string
          updated_at?: string
        }
        Update: {
          consent_at?: string | null
          customer_id?: string
          email?: string
          evidence?: string
          status?: string
          tenant_id?: string | null
          unsubscribe_hash?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "newsletter_consents_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: true
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "newsletter_consents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_admins: {
        Row: {
          company_login: boolean
          created_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_login?: boolean
          created_at?: string
          user_id: string
        }
        Update: {
          company_login?: boolean
          created_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ponto_reconciliations: {
        Row: {
          amount: number
          created_at: string
          invoice_id: string | null
          paid_at: string
          payment_ref: string | null
          purchase_invoice_id: string | null
          tenant_id: string | null
          transaction_key: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          invoice_id?: string | null
          paid_at: string
          payment_ref?: string | null
          purchase_invoice_id?: string | null
          tenant_id?: string | null
          transaction_key: string
        }
        Update: {
          amount?: number
          created_at?: string
          invoice_id?: string | null
          paid_at?: string
          payment_ref?: string | null
          purchase_invoice_id?: string | null
          tenant_id?: string | null
          transaction_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "ponto_reconciliations_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ponto_reconciliations_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ponto_reconciliations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ponto_transactions: {
        Row: {
          account_id: string
          amount: number
          counterpart_name: string | null
          execution_date: string | null
          remittance: string | null
          synced_at: string
          tenant_id: string | null
          transaction_key: string
        }
        ComputedFields: never
        Insert: {
          account_id: string
          amount: number
          counterpart_name?: string | null
          execution_date?: string | null
          remittance?: string | null
          synced_at?: string
          tenant_id?: string | null
          transaction_key: string
        }
        Update: {
          account_id?: string
          amount?: number
          counterpart_name?: string | null
          execution_date?: string | null
          remittance?: string | null
          synced_at?: string
          tenant_id?: string | null
          transaction_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "ponto_transactions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      portal_events: {
        Row: {
          created_at: string
          customer_id: string | null
          dedupe_key: string | null
          email: string | null
          id: string
          invoice_id: string | null
          kind: string
          meta: NonNullable<Json>
          quote_id: string | null
          tenant_id: string | null
          user_id: string | null
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id?: string | null
          dedupe_key?: string | null
          email?: string | null
          id?: string
          invoice_id?: string | null
          kind: string
          meta?: NonNullable<Json>
          quote_id?: string | null
          tenant_id?: string | null
          user_id?: string | null
          work_order_id?: string | null
        }
        Update: {
          created_at?: string
          customer_id?: string | null
          dedupe_key?: string | null
          email?: string | null
          id?: string
          invoice_id?: string | null
          kind?: string
          meta?: NonNullable<Json>
          quote_id?: string | null
          tenant_id?: string | null
          user_id?: string | null
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "portal_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          admin_only: boolean
          alias: string | null
          created_at: string
          description: string
          id: string
          name: string
          photo_paths: string[]
          price: number
          tenant_id: string | null
          unit: string
        }
        ComputedFields: never
        Insert: {
          admin_only?: boolean
          alias?: string | null
          created_at?: string
          description?: string
          id?: string
          name: string
          photo_paths?: string[]
          price?: number
          tenant_id?: string | null
          unit?: string
        }
        Update: {
          admin_only?: boolean
          alias?: string | null
          created_at?: string
          description?: string
          id?: string
          name?: string
          photo_paths?: string[]
          price?: number
          tenant_id?: string | null
          unit?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_booking_rules: {
        Row: {
          account: string
          id: string
          match_key: string
          supplier_id: string | null
          tenant_id: string | null
          updated_at: string
          uses: number
        }
        ComputedFields: never
        Insert: {
          account: string
          id?: string
          match_key: string
          supplier_id?: string | null
          tenant_id?: string | null
          updated_at?: string
          uses?: number
        }
        Update: {
          account?: string
          id?: string
          match_key?: string
          supplier_id?: string | null
          tenant_id?: string | null
          updated_at?: string
          uses?: number
        }
        Relationships: [
          {
            foreignKeyName: "purchase_booking_rules_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_booking_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_credit_allocations: {
        Row: {
          amount: number
          created_at: string
          created_by: string | null
          credit_id: string
          id: string
          invoice_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          created_by?: string | null
          credit_id: string
          id?: string
          invoice_id: string
          tenant_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          created_by?: string | null
          credit_id?: string
          id?: string
          invoice_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_credit_allocations_credit_id_fkey"
            columns: ["credit_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_credit_allocations_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_credit_allocations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_invoices: {
        Row: {
          accountant_sent_at: string | null
          bank_paid_base: number
          bank_payment_ref: string | null
          bank_transaction_key: string | null
          booked_at: string | null
          collection_booked_cost: number
          collection_booked_withheld_vat: number
          collection_purchase_entry: string | null
          created_at: string
          document_prepaid: number
          dokapi_document_id: string | null
          due_date: string | null
          email_message_id: string | null
          id: string
          invoice_date: string | null
          invoice_number: string | null
          kind: string
          lines: NonNullable<Json>
          net: number
          original_ubl_path: string | null
          paid_at: string | null
          payment_file_at: string | null
          payment_method: string
          payment_ref: string | null
          pdf_path: string | null
          peppyrus_message_id: string | null
          simpla_bill_id: number | null
          source: string
          status: string
          supplier_bic: string | null
          supplier_iban: string | null
          supplier_id: string | null
          supplier_name: string
          supplier_vat: string | null
          supplier_vat_rule: string
          tenant_id: string | null
          third_party_paid: number
          total: number
          upload_hash: string | null
          vat: number
          vat_deductible_percent: number
          purchase_paid_amount: number | null
        }
        ComputedFields: "purchase_paid_amount"
        Insert: {
          accountant_sent_at?: string | null
          bank_paid_base?: number
          bank_payment_ref?: string | null
          bank_transaction_key?: string | null
          booked_at?: string | null
          collection_booked_cost?: number
          collection_booked_withheld_vat?: number
          collection_purchase_entry?: string | null
          created_at?: string
          document_prepaid?: number
          dokapi_document_id?: string | null
          due_date?: string | null
          email_message_id?: string | null
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          kind?: string
          lines?: NonNullable<Json>
          net?: number
          original_ubl_path?: string | null
          paid_at?: string | null
          payment_file_at?: string | null
          payment_method?: string
          payment_ref?: string | null
          pdf_path?: string | null
          peppyrus_message_id?: string | null
          simpla_bill_id?: number | null
          source?: string
          status?: string
          supplier_bic?: string | null
          supplier_iban?: string | null
          supplier_id?: string | null
          supplier_name?: string
          supplier_vat?: string | null
          supplier_vat_rule?: string
          tenant_id?: string | null
          third_party_paid?: number
          total?: number
          upload_hash?: string | null
          vat?: number
          vat_deductible_percent?: number
        }
        Update: {
          accountant_sent_at?: string | null
          bank_paid_base?: number
          bank_payment_ref?: string | null
          bank_transaction_key?: string | null
          booked_at?: string | null
          collection_booked_cost?: number
          collection_booked_withheld_vat?: number
          collection_purchase_entry?: string | null
          created_at?: string
          document_prepaid?: number
          dokapi_document_id?: string | null
          due_date?: string | null
          email_message_id?: string | null
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          kind?: string
          lines?: NonNullable<Json>
          net?: number
          original_ubl_path?: string | null
          paid_at?: string | null
          payment_file_at?: string | null
          payment_method?: string
          payment_ref?: string | null
          pdf_path?: string | null
          peppyrus_message_id?: string | null
          simpla_bill_id?: number | null
          source?: string
          status?: string
          supplier_bic?: string | null
          supplier_iban?: string | null
          supplier_id?: string | null
          supplier_name?: string
          supplier_vat?: string | null
          supplier_vat_rule?: string
          tenant_id?: string | null
          third_party_paid?: number
          total?: number
          upload_hash?: string | null
          vat?: number
          vat_deductible_percent?: number
        }
        Relationships: [
          {
            foreignKeyName: "purchase_invoices_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_invoices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_mail_imports: {
        Row: {
          attachment_key: string
          created_at: string
          purchase_invoice_id: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          attachment_key: string
          created_at?: string
          purchase_invoice_id?: string | null
          tenant_id?: string | null
        }
        Update: {
          attachment_key?: string
          created_at?: string
          purchase_invoice_id?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_mail_imports_purchase_invoice_id_fkey"
            columns: ["purchase_invoice_id"]
            isOneToOne: false
            referencedRelation: "purchase_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_mail_imports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_section_items: {
        Row: {
          id: string
          product_id: string
          quantity: number
          section_id: string
          sort_order: number
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          id?: string
          product_id: string
          quantity?: number
          section_id: string
          sort_order?: number
          tenant_id?: string | null
        }
        Update: {
          id?: string
          product_id?: string
          quantity?: number
          section_id?: string
          sort_order?: number
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quote_section_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_section_items_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "quote_sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quote_section_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      quote_sections: {
        Row: {
          created_at: string
          id: string
          name: string
          sort_order: number
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          sort_order?: number
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quote_sections_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      quotes: {
        Row: {
          contract_end_date: string | null
          contract_id: string | null
          contract_repeat_every: number
          contract_repeat_unit: string
          contract_start_date: string | null
          created_at: string
          customer: NonNullable<Json>
          customer_id: string | null
          damage_cause: string | null
          damage_findings: string | null
          id: string
          intro: string | null
          kind: string
          lines: NonNullable<Json>
          net: number
          number: string
          photo_paths: string[]
          reminder_error: string | null
          reminder_sent_at: string | null
          reminder_stage: number
          sent_at: string | null
          signature: string | null
          signed_at: string | null
          signed_name: string | null
          site_city: string | null
          site_house_number: string | null
          site_postal_code: string | null
          site_street: string | null
          source_work_order_id: string | null
          status: string
          technician_id: string | null
          tenant_id: string | null
          token: string
          total: number
          use_site_address: boolean
          vat: number
          vat_rate: number
          work_order_id: string | null
        }
        ComputedFields: never
        Insert: {
          contract_end_date?: string | null
          contract_id?: string | null
          contract_repeat_every?: number
          contract_repeat_unit?: string
          contract_start_date?: string | null
          created_at?: string
          customer: NonNullable<Json>
          customer_id?: string | null
          damage_cause?: string | null
          damage_findings?: string | null
          id?: string
          intro?: string | null
          kind?: string
          lines: NonNullable<Json>
          net: number
          number: string
          photo_paths?: string[]
          reminder_error?: string | null
          reminder_sent_at?: string | null
          reminder_stage?: number
          sent_at?: string | null
          signature?: string | null
          signed_at?: string | null
          signed_name?: string | null
          site_city?: string | null
          site_house_number?: string | null
          site_postal_code?: string | null
          site_street?: string | null
          source_work_order_id?: string | null
          status?: string
          technician_id?: string | null
          tenant_id?: string | null
          token?: string
          total: number
          use_site_address?: boolean
          vat: number
          vat_rate?: number
          work_order_id?: string | null
        }
        Update: {
          contract_end_date?: string | null
          contract_id?: string | null
          contract_repeat_every?: number
          contract_repeat_unit?: string
          contract_start_date?: string | null
          created_at?: string
          customer?: NonNullable<Json>
          customer_id?: string | null
          damage_cause?: string | null
          damage_findings?: string | null
          id?: string
          intro?: string | null
          kind?: string
          lines?: NonNullable<Json>
          net?: number
          number?: string
          photo_paths?: string[]
          reminder_error?: string | null
          reminder_sent_at?: string | null
          reminder_stage?: number
          sent_at?: string | null
          signature?: string | null
          signed_at?: string | null
          signed_name?: string | null
          site_city?: string | null
          site_house_number?: string | null
          site_postal_code?: string | null
          site_street?: string | null
          source_work_order_id?: string | null
          status?: string
          technician_id?: string | null
          tenant_id?: string | null
          token?: string
          total?: number
          use_site_address?: boolean
          vat?: number
          vat_rate?: number
          work_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quotes_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_source_work_order_id_fkey"
            columns: ["source_work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_orders: {
        Row: {
          created_at: string
          customer: NonNullable<Json>
          customer_id: string
          id: string
          invoice_id: string | null
          lines: NonNullable<Json>
          net: number
          note: string
          number: string
          order_date: string
          status: string
          tenant_id: string
          total: number
          updated_at: string
          vat: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer: NonNullable<Json>
          customer_id: string
          id?: string
          invoice_id?: string | null
          lines?: NonNullable<Json>
          net?: number
          note?: string
          number: string
          order_date?: string
          status?: string
          tenant_id: string
          total?: number
          updated_at?: string
          vat?: number
        }
        Update: {
          created_at?: string
          customer?: NonNullable<Json>
          customer_id?: string
          id?: string
          invoice_id?: string | null
          lines?: NonNullable<Json>
          net?: number
          note?: string
          number?: string
          order_date?: string
          status?: string
          tenant_id?: string
          total?: number
          updated_at?: string
          vat?: number
        }
        Relationships: [
          {
            foreignKeyName: "sales_orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_orders_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_rebills: {
        Row: {
          bank_amount: number
          bank_tx_id: string
          company_id: string
          created_at: string
          created_by: string
          credit_allocation_id: string
          credit_note_id: string
          credited_amount: number
          customer_switch_confirmed: boolean
          evidence_amount: number | null
          evidence_document: string | null
          evidence_reference: string | null
          id: string
          idempotency_key: string
          original_fin_invoice_id: string
          receipt_confirmed: boolean
          receipt_mode: string
          replacement_amount: number
          replacement_invoice_id: string
          source_customer_id: string
          surplus_amount: number
          surplus_invoice_id: string | null
          target_customer_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          bank_amount: number
          bank_tx_id: string
          company_id: string
          created_at?: string
          created_by: string
          credit_allocation_id: string
          credit_note_id: string
          credited_amount: number
          customer_switch_confirmed?: boolean
          evidence_amount?: number | null
          evidence_document?: string | null
          evidence_reference?: string | null
          id?: string
          idempotency_key: string
          original_fin_invoice_id: string
          receipt_confirmed?: boolean
          receipt_mode?: string
          replacement_amount: number
          replacement_invoice_id: string
          source_customer_id: string
          surplus_amount?: number
          surplus_invoice_id?: string | null
          target_customer_id: string
          tenant_id: string
        }
        Update: {
          bank_amount?: number
          bank_tx_id?: string
          company_id?: string
          created_at?: string
          created_by?: string
          credit_allocation_id?: string
          credit_note_id?: string
          credited_amount?: number
          customer_switch_confirmed?: boolean
          evidence_amount?: number | null
          evidence_document?: string | null
          evidence_reference?: string | null
          id?: string
          idempotency_key?: string
          original_fin_invoice_id?: string
          receipt_confirmed?: boolean
          receipt_mode?: string
          replacement_amount?: number
          replacement_invoice_id?: string
          source_customer_id?: string
          surplus_amount?: number
          surplus_invoice_id?: string | null
          target_customer_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_rebills_bank_tx_id_fkey"
            columns: ["bank_tx_id"]
            isOneToOne: true
            referencedRelation: "fin_bank_tx"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_credit_allocation_id_fkey"
            columns: ["credit_allocation_id"]
            isOneToOne: false
            referencedRelation: "credit_note_allocations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_credit_note_id_fkey"
            columns: ["credit_note_id"]
            isOneToOne: true
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_original_fin_invoice_id_fkey"
            columns: ["original_fin_invoice_id"]
            isOneToOne: true
            referencedRelation: "fin_invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_replacement_invoice_id_fkey"
            columns: ["replacement_invoice_id"]
            isOneToOne: true
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_source_customer_id_fkey"
            columns: ["source_customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_surplus_invoice_id_fkey"
            columns: ["surplus_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_target_customer_id_fkey"
            columns: ["target_customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_rebills_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      settings: {
        Row: {
          accountant_email: string
          base_address: string
          brand_style: Json | null
          company_bic: string | null
          company_city: string | null
          company_email: string | null
          company_house_number: string | null
          company_iban: string | null
          company_logo: string | null
          company_name: string
          company_phone: string | null
          company_postal_code: string | null
          company_street: string | null
          company_terms_name: string | null
          company_terms_pdf: string | null
          company_vat: string
          company_website: string | null
          dashboard_product_groups: string[] | null
          disabled_modules: string[]
          document_layout: Json | null
          id: number
          insurance_report_ai_denial: Json | null
          invoice_prefix: string
          invoice_year_series: boolean
          km_rate: number
          mailbox_appointment: string | null
          mailbox_general: string | null
          mailbox_invoice: string | null
          newsletter_ai_denial: Json | null
          next_invoice_number: number
          next_quote_number: number
          payment_days: number
          peppol_active: boolean
          peppol_webhook_secret: string | null
          ponto_client_ciphertext: string | null
          ponto_last_sync: string | null
          portal_automations: NonNullable<Json>
          profile_fallback: boolean
          tenant_id: string | null
          terms_text: string | null
          vat_exempt: boolean
        }
        ComputedFields: never
        Insert: {
          accountant_email?: string
          base_address?: string
          brand_style?: Json | null
          company_bic?: string | null
          company_city?: string | null
          company_email?: string | null
          company_house_number?: string | null
          company_iban?: string | null
          company_logo?: string | null
          company_name?: string
          company_phone?: string | null
          company_postal_code?: string | null
          company_street?: string | null
          company_terms_name?: string | null
          company_terms_pdf?: string | null
          company_vat?: string
          company_website?: string | null
          dashboard_product_groups?: string[] | null
          disabled_modules?: string[]
          document_layout?: Json | null
          id?: number
          insurance_report_ai_denial?: Json | null
          invoice_prefix?: string
          invoice_year_series?: boolean
          km_rate?: number
          mailbox_appointment?: string | null
          mailbox_general?: string | null
          mailbox_invoice?: string | null
          newsletter_ai_denial?: Json | null
          next_invoice_number?: number
          next_quote_number?: number
          payment_days?: number
          peppol_active?: boolean
          peppol_webhook_secret?: string | null
          ponto_client_ciphertext?: string | null
          ponto_last_sync?: string | null
          portal_automations?: NonNullable<Json>
          profile_fallback?: boolean
          tenant_id?: string | null
          terms_text?: string | null
          vat_exempt?: boolean
        }
        Update: {
          accountant_email?: string
          base_address?: string
          brand_style?: Json | null
          company_bic?: string | null
          company_city?: string | null
          company_email?: string | null
          company_house_number?: string | null
          company_iban?: string | null
          company_logo?: string | null
          company_name?: string
          company_phone?: string | null
          company_postal_code?: string | null
          company_street?: string | null
          company_terms_name?: string | null
          company_terms_pdf?: string | null
          company_vat?: string
          company_website?: string | null
          dashboard_product_groups?: string[] | null
          disabled_modules?: string[]
          document_layout?: Json | null
          id?: number
          insurance_report_ai_denial?: Json | null
          invoice_prefix?: string
          invoice_year_series?: boolean
          km_rate?: number
          mailbox_appointment?: string | null
          mailbox_general?: string | null
          mailbox_invoice?: string | null
          newsletter_ai_denial?: Json | null
          next_invoice_number?: number
          next_quote_number?: number
          payment_days?: number
          peppol_active?: boolean
          peppol_webhook_secret?: string | null
          ponto_client_ciphertext?: string | null
          ponto_last_sync?: string | null
          portal_automations?: NonNullable<Json>
          profile_fallback?: boolean
          tenant_id?: string | null
          terms_text?: string | null
          vat_exempt?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      simpla_sync: {
        Row: {
          attempted_at: string | null
          created_at: string
          error: string | null
          remote_id: string | null
          status: string
          tenant_id: string | null
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          attempted_at?: string | null
          created_at?: string
          error?: string | null
          remote_id?: string | null
          status?: string
          tenant_id?: string | null
          work_order_id: string
        }
        Update: {
          attempted_at?: string | null
          created_at?: string
          error?: string | null
          remote_id?: string | null
          status?: string
          tenant_id?: string | null
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "simpla_sync_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "simpla_sync_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: true
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_moves: {
        Row: {
          created_at: string
          created_by: string | null
          delta: number
          description: string
          doc_date: string
          id: string
          kind: string
          product_id: string
          source_id: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          delta: number
          description?: string
          doc_date?: string
          id?: string
          kind?: string
          product_id: string
          source_id?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          delta?: number
          description?: string
          doc_date?: string
          id?: string
          kind?: string
          product_id?: string
          source_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_moves_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_moves_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          bic: string | null
          collection_agency: boolean
          created_at: string
          iban: string | null
          id: string
          match_key: string
          name: string
          payment_method: string
          tenant_id: string | null
          vat_deductible_percent: number
          vat_number: string | null
          vat_rule: string
        }
        ComputedFields: never
        Insert: {
          bic?: string | null
          collection_agency?: boolean
          created_at?: string
          iban?: string | null
          id?: string
          match_key: string
          name: string
          payment_method?: string
          tenant_id?: string | null
          vat_deductible_percent?: number
          vat_number?: string | null
          vat_rule?: string
        }
        Update: {
          bic?: string | null
          collection_agency?: boolean
          created_at?: string
          iban?: string | null
          id?: string
          match_key?: string
          name?: string
          payment_method?: string
          tenant_id?: string | null
          vat_deductible_percent?: number
          vat_number?: string | null
          vat_rule?: string
        }
        Relationships: [
          {
            foreignKeyName: "suppliers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      syndici: {
        Row: {
          billing_email: string | null
          city: string | null
          company: string
          contact: string | null
          created_at: string
          email: string | null
          house_number: string | null
          id: string
          phone: string | null
          postal_code: string | null
          street: string | null
          tenant_id: string | null
          updated_at: string
          vat_number: string | null
        }
        ComputedFields: never
        Insert: {
          billing_email?: string | null
          city?: string | null
          company: string
          contact?: string | null
          created_at?: string
          email?: string | null
          house_number?: string | null
          id?: string
          phone?: string | null
          postal_code?: string | null
          street?: string | null
          tenant_id?: string | null
          updated_at?: string
          vat_number?: string | null
        }
        Update: {
          billing_email?: string | null
          city?: string | null
          company?: string
          contact?: string | null
          created_at?: string
          email?: string | null
          house_number?: string | null
          id?: string
          phone?: string | null
          postal_code?: string | null
          street?: string | null
          tenant_id?: string | null
          updated_at?: string
          vat_number?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "syndici_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      technicians: {
        Row: {
          can_payment: boolean
          ccv_terminal_id: string | null
          color: string | null
          created_at: string
          email: string | null
          external_planning: boolean
          id: string
          large_text: boolean
          manual_time_entry: boolean
          name: string
          phone: string | null
          product_scope: string
          show_contact: boolean
          show_prices: boolean
          show_signed: boolean
          tenant_id: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          can_payment?: boolean
          ccv_terminal_id?: string | null
          color?: string | null
          created_at?: string
          email?: string | null
          external_planning?: boolean
          id?: string
          large_text?: boolean
          manual_time_entry?: boolean
          name: string
          phone?: string | null
          product_scope?: string
          show_contact?: boolean
          show_prices?: boolean
          show_signed?: boolean
          tenant_id?: string | null
          user_id?: string | null
        }
        Update: {
          can_payment?: boolean
          ccv_terminal_id?: string | null
          color?: string | null
          created_at?: string
          email?: string | null
          external_planning?: boolean
          id?: string
          large_text?: boolean
          manual_time_entry?: boolean
          name?: string
          phone?: string | null
          product_scope?: string
          show_contact?: boolean
          show_prices?: boolean
          show_signed?: boolean
          tenant_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "technicians_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_counters: {
        Row: {
          name: string
          tenant_id: string
          value: number
        }
        ComputedFields: never
        Insert: {
          name: string
          tenant_id: string
          value?: number
        }
        Update: {
          name?: string
          tenant_id?: string
          value?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_counters_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_peppol_tests: {
        Row: {
          api_key: string
          checked_at: string | null
          created_at: string
          environment: string
          id: string
          participant_id: string | null
          sender_id: string | null
          tenant_id: string
          test_message_id: string | null
          test_number: string | null
          test_received_at: string | null
          test_result: Json | null
          test_sent_at: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          api_key: string
          checked_at?: string | null
          created_at?: string
          environment?: string
          id?: string
          participant_id?: string | null
          sender_id?: string | null
          tenant_id: string
          test_message_id?: string | null
          test_number?: string | null
          test_received_at?: string | null
          test_result?: Json | null
          test_sent_at?: string | null
          updated_at?: string
        }
        Update: {
          api_key?: string
          checked_at?: string | null
          created_at?: string
          environment?: string
          id?: string
          participant_id?: string | null
          sender_id?: string | null
          tenant_id?: string
          test_message_id?: string | null
          test_number?: string | null
          test_received_at?: string | null
          test_result?: Json | null
          test_sent_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_peppol_tests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_trial_imports: {
        Row: {
          archive_hash: string
          created_at: string
          payload: NonNullable<Json>
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          archive_hash: string
          created_at?: string
          payload: NonNullable<Json>
          tenant_id: string
        }
        Update: {
          archive_hash?: string
          created_at?: string
          payload?: NonNullable<Json>
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_trial_imports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          contact_email: string
          created_at: string
          document_mode: string
          id: string
          is_home: boolean
          locked_modules: string[]
          name: string
          note: string
          options_off: string[]
          status: string
        }
        ComputedFields: never
        Insert: {
          contact_email?: string
          created_at?: string
          document_mode?: string
          id?: string
          is_home?: boolean
          locked_modules?: string[]
          name: string
          note?: string
          options_off?: string[]
          status?: string
        }
        Update: {
          contact_email?: string
          created_at?: string
          document_mode?: string
          id?: string
          is_home?: boolean
          locked_modules?: string[]
          name?: string
          note?: string
          options_off?: string[]
          status?: string
        }
        Relationships: []
      }
      time_entries: {
        Row: {
          ended_at: string | null
          id: string
          started_at: string
          tenant_id: string | null
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          ended_at?: string | null
          id?: string
          started_at?: string
          tenant_id?: string | null
          work_order_id: string
        }
        Update: {
          ended_at?: string | null
          id?: string
          started_at?: string
          tenant_id?: string | null
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "time_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_entries_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_approved_devices: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          device_name: string
          id: string
          last_seen_at: string | null
          requested_at: string
          status: string
          tenant_id: string | null
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          device_name: string
          id?: string
          last_seen_at?: string | null
          requested_at?: string
          status?: string
          tenant_id?: string | null
          token_hash: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          device_name?: string
          id?: string
          last_seen_at?: string | null
          requested_at?: string
          status?: string
          tenant_id?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_approved_devices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_birthday_email_jobs: {
        Row: {
          attempts: number
          birthday_date: string
          created_at: string
          employee_id: string
          error_message: string | null
          id: string
          recipient_email: string
          sent_at: string | null
          status: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          birthday_date: string
          created_at?: string
          employee_id: string
          error_message?: string | null
          id?: string
          recipient_email: string
          sent_at?: string | null
          status?: string
          tenant_id?: string | null
        }
        Update: {
          attempts?: number
          birthday_date?: string
          created_at?: string
          employee_id?: string
          error_message?: string | null
          id?: string
          recipient_email?: string
          sent_at?: string | null
          status?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_birthday_email_jobs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_calendar_event_reminders: {
        Row: {
          cancelled_at: string | null
          event_id: string
          event_time: string | null
          lead_days: number[]
          lead_minutes: number[]
          skipped_dates: string[]
          tenant_id: string | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          cancelled_at?: string | null
          event_id: string
          event_time?: string | null
          lead_days?: number[]
          lead_minutes?: number[]
          skipped_dates?: string[]
          tenant_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          cancelled_at?: string | null
          event_id?: string
          event_time?: string | null
          lead_days?: number[]
          lead_minutes?: number[]
          skipped_dates?: string[]
          tenant_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_calendar_event_reminders_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: true
            referencedRelation: "tk_calendar_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_calendar_event_reminders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_calendar_events: {
        Row: {
          body: string
          created_at: string
          created_by: string
          employee_id: string | null
          event_date: string
          id: string
          notify_all: boolean
          popup_enabled: boolean
          recurrence_interval: number
          recurrence_unit: string
          recurrence_until: string | null
          tenant_id: string | null
          title: string
        }
        ComputedFields: never
        Insert: {
          body?: string
          created_at?: string
          created_by: string
          employee_id?: string | null
          event_date: string
          id?: string
          notify_all?: boolean
          popup_enabled?: boolean
          recurrence_interval?: number
          recurrence_unit?: string
          recurrence_until?: string | null
          tenant_id?: string | null
          title: string
        }
        Update: {
          body?: string
          created_at?: string
          created_by?: string
          employee_id?: string | null
          event_date?: string
          id?: string
          notify_all?: boolean
          popup_enabled?: boolean
          recurrence_interval?: number
          recurrence_unit?: string
          recurrence_until?: string | null
          tenant_id?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_calendar_events_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_calendar_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_calendar_notification_reads: {
        Row: {
          employee_id: string
          notification_key: string
          occurrence_date: string
          read_at: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          employee_id: string
          notification_key: string
          occurrence_date: string
          read_at?: string
          tenant_id?: string | null
        }
        Update: {
          employee_id?: string
          notification_key?: string
          occurrence_date?: string
          read_at?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_calendar_notification_reads_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_calendar_notification_reads_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_calendar_settings: {
        Row: {
          birthday_notify_all: boolean
          id: boolean
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          birthday_notify_all?: boolean
          id?: boolean
          tenant_id?: string | null
        }
        Update: {
          birthday_notify_all?: boolean
          id?: boolean
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_calendar_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_clock_access_events: {
        Row: {
          action: string
          actor: string | null
          created_at: string
          detail: string | null
          employee_id: string | null
          ends_on: string | null
          id: string
          tenant_id: string | null
          time_entry_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor?: string | null
          created_at?: string
          detail?: string | null
          employee_id?: string | null
          ends_on?: string | null
          id?: string
          tenant_id?: string | null
          time_entry_id?: string | null
        }
        Update: {
          action?: string
          actor?: string | null
          created_at?: string
          detail?: string | null
          employee_id?: string | null
          ends_on?: string | null
          id?: string
          tenant_id?: string | null
          time_entry_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_clock_access_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_clock_settings: {
        Row: {
          clock_writer: string
          kiosk_enforced: boolean
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          clock_writer?: string
          kiosk_enforced?: boolean
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          clock_writer?: string
          kiosk_enforced?: boolean
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_clock_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_company_settings: {
        Row: {
          city: string | null
          company_name: string
          country: string
          created_at: string
          default_schedule: string | null
          default_weekly_hours: number
          email: string | null
          enterprise_number: string | null
          extra_clauses: string | null
          id: string
          insurance_company: string | null
          joint_committee: string | null
          legal_form: string | null
          phone: string | null
          postal_code: string | null
          representative_name: string | null
          representative_role: string | null
          rsz_number: string | null
          social_secretariat: string | null
          street_address: string | null
          tenant_id: string | null
          updated_at: string
          vat_number: string | null
          website: string | null
          workplace_address: string | null
        }
        ComputedFields: never
        Insert: {
          city?: string | null
          company_name?: string
          country?: string
          created_at?: string
          default_schedule?: string | null
          default_weekly_hours?: number
          email?: string | null
          enterprise_number?: string | null
          extra_clauses?: string | null
          id?: string
          insurance_company?: string | null
          joint_committee?: string | null
          legal_form?: string | null
          phone?: string | null
          postal_code?: string | null
          representative_name?: string | null
          representative_role?: string | null
          rsz_number?: string | null
          social_secretariat?: string | null
          street_address?: string | null
          tenant_id?: string | null
          updated_at?: string
          vat_number?: string | null
          website?: string | null
          workplace_address?: string | null
        }
        Update: {
          city?: string | null
          company_name?: string
          country?: string
          created_at?: string
          default_schedule?: string | null
          default_weekly_hours?: number
          email?: string | null
          enterprise_number?: string | null
          extra_clauses?: string | null
          id?: string
          insurance_company?: string | null
          joint_committee?: string | null
          legal_form?: string | null
          phone?: string | null
          postal_code?: string | null
          representative_name?: string | null
          representative_role?: string | null
          rsz_number?: string | null
          social_secretariat?: string | null
          street_address?: string | null
          tenant_id?: string | null
          updated_at?: string
          vat_number?: string | null
          website?: string | null
          workplace_address?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_company_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_absences: {
        Row: {
          absence_type: string
          created_at: string
          employee_id: string
          ends_on: string
          id: string
          notes: string | null
          starts_on: string
          status: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          absence_type: string
          created_at?: string
          employee_id: string
          ends_on: string
          id?: string
          notes?: string | null
          starts_on: string
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          absence_type?: string
          created_at?: string
          employee_id?: string
          ends_on?: string
          id?: string
          notes?: string | null
          starts_on?: string
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_absences_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_absences_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_clock_access: {
        Row: {
          allowed: boolean
          employee_id: string
          ends_on: string | null
          tenant_id: string | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          allowed?: boolean
          employee_id: string
          ends_on?: string | null
          tenant_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          allowed?: boolean
          employee_id?: string
          ends_on?: string | null
          tenant_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_clock_access_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: true
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_clock_access_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_contract_shares: {
        Row: {
          contract_id: string
          shared_at: string
          shared_by: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          contract_id: string
          shared_at?: string
          shared_by?: string | null
          tenant_id?: string | null
        }
        Update: {
          contract_id?: string
          shared_at?: string
          shared_by?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_contract_shares_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: true
            referencedRelation: "tk_employment_contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_contract_shares_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_crew_assignments: {
        Row: {
          assigned_by: string | null
          created_at: string
          employee_id: string
          ended_at: string | null
          id: string
          note: string | null
          started_at: string
          technician_id: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          assigned_by?: string | null
          created_at?: string
          employee_id: string
          ended_at?: string | null
          id?: string
          note?: string | null
          started_at?: string
          technician_id: string
          tenant_id?: string | null
        }
        Update: {
          assigned_by?: string | null
          created_at?: string
          employee_id?: string
          ended_at?: string | null
          id?: string
          note?: string | null
          started_at?: string
          technician_id?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_crew_assignments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_crew_assignments_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_crew_assignments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_crews: {
        Row: {
          created_at: string
          employee_id: string
          technician_id: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          employee_id: string
          technician_id: string
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          employee_id?: string
          technician_id?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_crews_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_crews_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_crews_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_document_shares: {
        Row: {
          document_id: string
          shared_at: string
          shared_by: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          document_id: string
          shared_at?: string
          shared_by?: string | null
          tenant_id?: string | null
        }
        Update: {
          document_id?: string
          shared_at?: string
          shared_by?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_document_shares_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: true
            referencedRelation: "tk_employee_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_document_shares_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_documents: {
        Row: {
          created_at: string
          document_type: string
          employee_id: string
          expires_on: string | null
          file_name: string
          file_size: number
          id: string
          mime_type: string
          storage_path: string
          tenant_id: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_type?: string
          employee_id: string
          expires_on?: string | null
          file_name: string
          file_size: number
          id?: string
          mime_type: string
          storage_path: string
          tenant_id?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          document_type?: string
          employee_id?: string
          expires_on?: string | null
          file_name?: string
          file_size?: number
          id?: string
          mime_type?: string
          storage_path?: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_documents_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_documents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_hours_history: {
        Row: {
          created_at: string
          created_by: string | null
          daily_schedule: Json | null
          effective_from: string
          employee_id: string
          id: string
          tenant_id: string | null
          weekly_hours: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          daily_schedule?: Json | null
          effective_from: string
          employee_id: string
          id?: string
          tenant_id?: string | null
          weekly_hours: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          daily_schedule?: Json | null
          effective_from?: string
          employee_id?: string
          id?: string
          tenant_id?: string | null
          weekly_hours?: number
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_hours_history_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_hours_history_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_incidents: {
        Row: {
          created_at: string
          created_by: string
          employee_id: string
          ends_on: string
          id: string
          incident_type: string
          late_minutes: number | null
          message_id: string | null
          observation: string
          occurred_on: string
          sent_at: string | null
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          employee_id: string
          ends_on: string
          id?: string
          incident_type: string
          late_minutes?: number | null
          message_id?: string | null
          observation?: string
          occurred_on: string
          sent_at?: string | null
          tenant_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          employee_id?: string
          ends_on?: string
          id?: string
          incident_type?: string
          late_minutes?: number | null
          message_id?: string | null
          observation?: string
          occurred_on?: string
          sent_at?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_incidents_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_incidents_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "tk_employee_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_incidents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_message_reads: {
        Row: {
          employee_id: string
          id: string
          message_id: string
          read_at: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          employee_id: string
          id?: string
          message_id: string
          read_at?: string
          tenant_id?: string | null
        }
        Update: {
          employee_id?: string
          id?: string
          message_id?: string
          read_at?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_message_reads_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_message_reads_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "tk_employee_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_message_reads_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_messages: {
        Row: {
          active: boolean
          body: string
          created_at: string
          created_by: string | null
          employee_id: string | null
          expires_on: string | null
          id: string
          tenant_id: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          body: string
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          expires_on?: string | null
          id?: string
          tenant_id?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          body?: string
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          expires_on?: string | null
          id?: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_messages_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_notes: {
        Row: {
          content: string
          created_at: string
          created_by: string
          employee_id: string
          id: string
          note_date: string
          tenant_id: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          content: string
          created_at?: string
          created_by: string
          employee_id: string
          id?: string
          note_date?: string
          tenant_id?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          content?: string
          created_at?: string
          created_by?: string
          employee_id?: string
          id?: string
          note_date?: string
          tenant_id?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_notes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_password_invitations: {
        Row: {
          consumed_at: string | null
          created_at: string
          employee_id: string
          expires_at: string
          tenant_id: string | null
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          consumed_at?: string | null
          created_at?: string
          employee_id: string
          expires_at: string
          tenant_id?: string | null
          token_hash: string
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          employee_id?: string
          expires_at?: string
          tenant_id?: string | null
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_password_invitations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: true
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_password_invitations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employee_profiles: {
        Row: {
          birth_date: string | null
          birth_place: string | null
          city: string | null
          contract_type: string | null
          country: string | null
          created_at: string
          daily_schedule: Json | null
          day_hourly_rate: number | null
          department: string | null
          email: string | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          employee_id: string
          employment_start_date: string | null
          employment_status: string
          iban: string | null
          is_contractor: boolean
          job_category: string | null
          job_tasks: string | null
          job_title: string | null
          joint_committee: string | null
          monthly_report_enabled: boolean
          national_number: string | null
          overtime_calculation_mode: string
          phone: string | null
          postal_code: string | null
          salary_advances: NonNullable<Json>
          salary_settlement_day: number
          special_hourly_rate: number | null
          split_special_hours: boolean
          street_address: string | null
          tenant_id: string | null
          updated_at: string
          weekly_hours: number | null
        }
        ComputedFields: never
        Insert: {
          birth_date?: string | null
          birth_place?: string | null
          city?: string | null
          contract_type?: string | null
          country?: string | null
          created_at?: string
          daily_schedule?: Json | null
          day_hourly_rate?: number | null
          department?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          employee_id: string
          employment_start_date?: string | null
          employment_status?: string
          iban?: string | null
          is_contractor?: boolean
          job_category?: string | null
          job_tasks?: string | null
          job_title?: string | null
          joint_committee?: string | null
          monthly_report_enabled?: boolean
          national_number?: string | null
          overtime_calculation_mode?: string
          phone?: string | null
          postal_code?: string | null
          salary_advances?: NonNullable<Json>
          salary_settlement_day?: number
          special_hourly_rate?: number | null
          split_special_hours?: boolean
          street_address?: string | null
          tenant_id?: string | null
          updated_at?: string
          weekly_hours?: number | null
        }
        Update: {
          birth_date?: string | null
          birth_place?: string | null
          city?: string | null
          contract_type?: string | null
          country?: string | null
          created_at?: string
          daily_schedule?: Json | null
          day_hourly_rate?: number | null
          department?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          employee_id?: string
          employment_start_date?: string | null
          employment_status?: string
          iban?: string | null
          is_contractor?: boolean
          job_category?: string | null
          job_tasks?: string | null
          job_title?: string | null
          joint_committee?: string | null
          monthly_report_enabled?: boolean
          national_number?: string | null
          overtime_calculation_mode?: string
          phone?: string | null
          postal_code?: string | null
          salary_advances?: NonNullable<Json>
          salary_settlement_day?: number
          special_hourly_rate?: number | null
          split_special_hours?: boolean
          street_address?: string | null
          tenant_id?: string | null
          updated_at?: string
          weekly_hours?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employee_profiles_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: true
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employee_profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employees: {
        Row: {
          active: boolean
          created_at: string
          current_technician_id: string | null
          id: string
          name: string
          pin: string
          tenant_id: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          current_technician_id?: string | null
          id?: string
          name: string
          pin: string
          tenant_id?: string | null
          user_id?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          current_technician_id?: string | null
          id?: string
          name?: string
          pin?: string
          tenant_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employees_current_technician_id_fkey"
            columns: ["current_technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employees_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_employment_contracts: {
        Row: {
          body: string
          contract_type: string
          created_at: string
          created_by: string | null
          employee_id: string
          employee_signature_image: string | null
          employee_signed_at: string | null
          employee_signed_device: string | null
          employee_signed_name: string | null
          employer_signature_image: string | null
          employer_signed_at: string | null
          employer_signed_name: string | null
          ends_on: string | null
          extra_clauses: string | null
          id: string
          job_title: string | null
          joint_committee: string | null
          notice_clause: string | null
          params: NonNullable<Json>
          schedule: string | null
          starts_on: string | null
          status: string
          student_yearly_hours: number | null
          tenant_id: string | null
          trial_clause: string | null
          updated_at: string
          wage_amount: number | null
          wage_mode: string
          weekly_hours: number | null
          workplace: string | null
        }
        ComputedFields: never
        Insert: {
          body?: string
          contract_type?: string
          created_at?: string
          created_by?: string | null
          employee_id: string
          employee_signature_image?: string | null
          employee_signed_at?: string | null
          employee_signed_device?: string | null
          employee_signed_name?: string | null
          employer_signature_image?: string | null
          employer_signed_at?: string | null
          employer_signed_name?: string | null
          ends_on?: string | null
          extra_clauses?: string | null
          id?: string
          job_title?: string | null
          joint_committee?: string | null
          notice_clause?: string | null
          params?: NonNullable<Json>
          schedule?: string | null
          starts_on?: string | null
          status?: string
          student_yearly_hours?: number | null
          tenant_id?: string | null
          trial_clause?: string | null
          updated_at?: string
          wage_amount?: number | null
          wage_mode?: string
          weekly_hours?: number | null
          workplace?: string | null
        }
        Update: {
          body?: string
          contract_type?: string
          created_at?: string
          created_by?: string | null
          employee_id?: string
          employee_signature_image?: string | null
          employee_signed_at?: string | null
          employee_signed_device?: string | null
          employee_signed_name?: string | null
          employer_signature_image?: string | null
          employer_signed_at?: string | null
          employer_signed_name?: string | null
          ends_on?: string | null
          extra_clauses?: string | null
          id?: string
          job_title?: string | null
          joint_committee?: string | null
          notice_clause?: string | null
          params?: NonNullable<Json>
          schedule?: string | null
          starts_on?: string | null
          status?: string
          student_yearly_hours?: number | null
          tenant_id?: string | null
          trial_clause?: string | null
          updated_at?: string
          wage_amount?: number | null
          wage_mode?: string
          weekly_hours?: number | null
          workplace?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_employment_contracts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_employment_contracts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_import_files: {
        Row: {
          actor: string
          byte_size: number
          created_at: string
          document_id: string
          employee_id: string
          id: string
          kind: string
          object_id: string | null
          object_version: string | null
          reservation_id: string | null
          run_id: string
          sha256: string
          storage_path: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor: string
          byte_size: number
          created_at?: string
          document_id: string
          employee_id: string
          id?: string
          kind: string
          object_id?: string | null
          object_version?: string | null
          reservation_id?: string | null
          run_id: string
          sha256: string
          storage_path: string
          tenant_id?: string | null
        }
        Update: {
          actor?: string
          byte_size?: number
          created_at?: string
          document_id?: string
          employee_id?: string
          id?: string
          kind?: string
          object_id?: string | null
          object_version?: string | null
          reservation_id?: string | null
          run_id?: string
          sha256?: string
          storage_path?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_import_files_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "tk_import_files"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_import_files_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "tk_import_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_import_run_rows: {
        Row: {
          before_values: Json | null
          detail: Json | null
          op: string
          reason: string | null
          row_hash: string
          row_key: string
          run_id: string
          table_name: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          before_values?: Json | null
          detail?: Json | null
          op?: string
          reason?: string | null
          row_hash: string
          row_key: string
          run_id: string
          table_name: string
          tenant_id?: string | null
        }
        Update: {
          before_values?: Json | null
          detail?: Json | null
          op?: string
          reason?: string | null
          row_hash?: string
          row_key?: string
          run_id?: string
          table_name?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_import_run_rows_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "tk_import_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_import_runs: {
        Row: {
          actor: string
          blockers: number
          category: string | null
          created_at: string
          held: number
          id: string
          kind: string
          of_run: string | null
          plan_hash: string
          proof_final: boolean
          rows_written: number
          source_commit: string | null
          source_confirmed: boolean
          source_exported_at: string | null
          source_format: string | null
          source_frozen_at: string | null
          source_hash: string
          source_kind: string | null
          source_manifest_hash: string | null
          summary: NonNullable<Json>
          target_fingerprint: string | null
          tenant_id: string | null
          to_insert: number
        }
        ComputedFields: never
        Insert: {
          actor: string
          blockers?: number
          category?: string | null
          created_at?: string
          held?: number
          id?: string
          kind: string
          of_run?: string | null
          plan_hash: string
          proof_final?: boolean
          rows_written?: number
          source_commit?: string | null
          source_confirmed?: boolean
          source_exported_at?: string | null
          source_format?: string | null
          source_frozen_at?: string | null
          source_hash: string
          source_kind?: string | null
          source_manifest_hash?: string | null
          summary?: NonNullable<Json>
          target_fingerprint?: string | null
          tenant_id?: string | null
          to_insert?: number
        }
        Update: {
          actor?: string
          blockers?: number
          category?: string | null
          created_at?: string
          held?: number
          id?: string
          kind?: string
          of_run?: string | null
          plan_hash?: string
          proof_final?: boolean
          rows_written?: number
          source_commit?: string | null
          source_confirmed?: boolean
          source_exported_at?: string | null
          source_format?: string | null
          source_frozen_at?: string | null
          source_hash?: string
          source_kind?: string | null
          source_manifest_hash?: string | null
          summary?: NonNullable<Json>
          target_fingerprint?: string | null
          tenant_id?: string | null
          to_insert?: number
        }
        Relationships: [
          {
            foreignKeyName: "tk_import_runs_of_run_fkey"
            columns: ["of_run"]
            isOneToOne: false
            referencedRelation: "tk_import_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_leave_request_documents: {
        Row: {
          created_at: string
          document_id: string
          employee_id: string
          file_sha256: string
          request_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_id: string
          employee_id: string
          file_sha256: string
          request_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          document_id?: string
          employee_id?: string
          file_sha256?: string
          request_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_leave_request_documents_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: true
            referencedRelation: "tk_employee_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_leave_request_documents_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_leave_request_documents_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "tk_leave_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_leave_request_documents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_leave_requests: {
        Row: {
          absence_id: string | null
          created_at: string
          employee_id: string
          ends_on: string
          hours: number | null
          id: string
          note: string | null
          request_type: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          starts_on: string
          status: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          absence_id?: string | null
          created_at?: string
          employee_id: string
          ends_on: string
          hours?: number | null
          id?: string
          note?: string | null
          request_type?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          starts_on: string
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          absence_id?: string | null
          created_at?: string
          employee_id?: string
          ends_on?: string
          hours?: number | null
          id?: string
          note?: string | null
          request_type?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          starts_on?: string
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_leave_requests_absence_id_fkey"
            columns: ["absence_id"]
            isOneToOne: false
            referencedRelation: "tk_employee_absences"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_leave_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_leave_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_monthly_report_jobs: {
        Row: {
          attempts: number
          created_at: string
          employee_id: string
          error_message: string | null
          id: string
          recipient_email: string
          report_month: string
          sent_at: string | null
          status: string
          storage_path: string | null
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          created_at?: string
          employee_id: string
          error_message?: string | null
          id?: string
          recipient_email: string
          report_month: string
          sent_at?: string | null
          status?: string
          storage_path?: string | null
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          employee_id?: string
          error_message?: string | null
          id?: string
          recipient_email?: string
          report_month?: string
          sent_at?: string | null
          status?: string
          storage_path?: string | null
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_monthly_report_jobs_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_monthly_report_jobs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_overtime_adjustments: {
        Row: {
          adjustment_type: string
          created_at: string
          created_by: string | null
          effective_on: string
          employee_id: string
          id: string
          leave_request_id: string | null
          minutes: number
          note: string | null
          source_week: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          adjustment_type: string
          created_at?: string
          created_by?: string | null
          effective_on?: string
          employee_id: string
          id?: string
          leave_request_id?: string | null
          minutes: number
          note?: string | null
          source_week: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          adjustment_type?: string
          created_at?: string
          created_by?: string | null
          effective_on?: string
          employee_id?: string
          id?: string
          leave_request_id?: string | null
          minutes?: number
          note?: string | null
          source_week?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_overtime_adjustments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_overtime_adjustments_leave_request_id_fkey"
            columns: ["leave_request_id"]
            isOneToOne: true
            referencedRelation: "tk_leave_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_overtime_adjustments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_overtime_week_notes: {
        Row: {
          created_at: string
          created_by: string | null
          employee_id: string
          id: string
          note: string
          tenant_id: string | null
          week_start: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          employee_id: string
          id?: string
          note: string
          tenant_id?: string | null
          week_start: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          employee_id?: string
          id?: string
          note?: string
          tenant_id?: string | null
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_overtime_week_notes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_overtime_week_notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_payroll_profiles: {
        Row: {
          barema: string | null
          bv_scale: string
          created_at: string
          dependents: number
          employee_id: string
          fixed_bv_monthly: number | null
          holiday_parameters: NonNullable<Json>
          holiday_pay_enabled: boolean
          hourly_wage: number | null
          id: string
          monthly_wage: number | null
          notes: string | null
          simulation_parameters: NonNullable<Json>
          status: string
          tenant_id: string | null
          updated_at: string
          wage_mode: string
          weekly_hours: number | null
          year_end_bonus_enabled: boolean
        }
        ComputedFields: never
        Insert: {
          barema?: string | null
          bv_scale?: string
          created_at?: string
          dependents?: number
          employee_id: string
          fixed_bv_monthly?: number | null
          holiday_parameters?: NonNullable<Json>
          holiday_pay_enabled?: boolean
          hourly_wage?: number | null
          id?: string
          monthly_wage?: number | null
          notes?: string | null
          simulation_parameters?: NonNullable<Json>
          status?: string
          tenant_id?: string | null
          updated_at?: string
          wage_mode?: string
          weekly_hours?: number | null
          year_end_bonus_enabled?: boolean
        }
        Update: {
          barema?: string | null
          bv_scale?: string
          created_at?: string
          dependents?: number
          employee_id?: string
          fixed_bv_monthly?: number | null
          holiday_parameters?: NonNullable<Json>
          holiday_pay_enabled?: boolean
          hourly_wage?: number | null
          id?: string
          monthly_wage?: number | null
          notes?: string | null
          simulation_parameters?: NonNullable<Json>
          status?: string
          tenant_id?: string | null
          updated_at?: string
          wage_mode?: string
          weekly_hours?: number | null
          year_end_bonus_enabled?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "tk_payroll_profiles_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: true
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_payroll_profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_payroll_runs: {
        Row: {
          bv: number
          created_at: string
          employee_id: string
          employer_cost: number
          gross: number
          holiday_pay_reserve: number
          id: string
          net: number
          paid_at: string | null
          paid_by: string | null
          period_month: string
          rsz_employee: number
          rsz_employer: number
          snapshot: NonNullable<Json>
          status: string
          taxable: number
          tenant_id: string | null
          updated_at: string
          warnings: NonNullable<Json>
          worked_day_minutes: number
          worked_minutes: number
          worked_special_minutes: number
          year_end_bonus_reserve: number
        }
        ComputedFields: never
        Insert: {
          bv?: number
          created_at?: string
          employee_id: string
          employer_cost?: number
          gross?: number
          holiday_pay_reserve?: number
          id?: string
          net?: number
          paid_at?: string | null
          paid_by?: string | null
          period_month: string
          rsz_employee?: number
          rsz_employer?: number
          snapshot?: NonNullable<Json>
          status: string
          taxable?: number
          tenant_id?: string | null
          updated_at?: string
          warnings?: NonNullable<Json>
          worked_day_minutes?: number
          worked_minutes?: number
          worked_special_minutes?: number
          year_end_bonus_reserve?: number
        }
        Update: {
          bv?: number
          created_at?: string
          employee_id?: string
          employer_cost?: number
          gross?: number
          holiday_pay_reserve?: number
          id?: string
          net?: number
          paid_at?: string | null
          paid_by?: string | null
          period_month?: string
          rsz_employee?: number
          rsz_employer?: number
          snapshot?: NonNullable<Json>
          status?: string
          taxable?: number
          tenant_id?: string | null
          updated_at?: string
          warnings?: NonNullable<Json>
          worked_day_minutes?: number
          worked_minutes?: number
          worked_special_minutes?: number
          year_end_bonus_reserve?: number
        }
        Relationships: [
          {
            foreignKeyName: "tk_payroll_runs_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_payroll_runs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_payroll_settings: {
        Row: {
          bv_brackets: NonNullable<Json>
          dependent_reduction_per_person: number
          disclaimer: string
          employee_rsz_pct: number
          employer_rsz_pct: number
          holiday_pay_reserve_pct: number
          id: string
          student_employee_pct: number
          student_employer_pct: number
          student_yearly_hours_limit: number
          tenant_id: string | null
          updated_at: string
          year_end_bonus_reserve_pct: number
        }
        ComputedFields: never
        Insert: {
          bv_brackets?: NonNullable<Json>
          dependent_reduction_per_person?: number
          disclaimer?: string
          employee_rsz_pct?: number
          employer_rsz_pct?: number
          holiday_pay_reserve_pct?: number
          id?: string
          student_employee_pct?: number
          student_employer_pct?: number
          student_yearly_hours_limit?: number
          tenant_id?: string | null
          updated_at?: string
          year_end_bonus_reserve_pct?: number
        }
        Update: {
          bv_brackets?: NonNullable<Json>
          dependent_reduction_per_person?: number
          disclaimer?: string
          employee_rsz_pct?: number
          employer_rsz_pct?: number
          holiday_pay_reserve_pct?: number
          id?: string
          student_employee_pct?: number
          student_employer_pct?: number
          student_yearly_hours_limit?: number
          tenant_id?: string | null
          updated_at?: string
          year_end_bonus_reserve_pct?: number
        }
        Relationships: [
          {
            foreignKeyName: "tk_payroll_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_source_user_roles: {
        Row: {
          created_at: string
          id: string
          role: string
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at: string
          id: string
          role: string
          tenant_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: string
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_source_user_roles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_time_entries: {
        Row: {
          clock_in: string
          clock_out: string | null
          created_at: string
          employee_id: string
          id: string
          tenant_id: string | null
        }
        ComputedFields: never
        Insert: {
          clock_in?: string
          clock_out?: string | null
          created_at?: string
          employee_id: string
          id?: string
          tenant_id?: string | null
        }
        Update: {
          clock_in?: string
          clock_out?: string | null
          created_at?: string
          employee_id?: string
          id?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tk_time_entries_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_time_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_time_entry_changes: {
        Row: {
          action: string
          actor: string
          after_row: Json | null
          before_row: Json | null
          created_at: string
          effects: NonNullable<Json>
          employee_id: string
          entry_id: string
          id: string
          reason: string
          request_id: string | null
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor: string
          after_row?: Json | null
          before_row?: Json | null
          created_at?: string
          effects?: NonNullable<Json>
          employee_id: string
          entry_id: string
          id?: string
          reason: string
          request_id?: string | null
          tenant_id: string
        }
        Update: {
          action?: string
          actor?: string
          after_row?: Json | null
          before_row?: Json | null
          created_at?: string
          effects?: NonNullable<Json>
          employee_id?: string
          entry_id?: string
          id?: string
          reason?: string
          request_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_time_entry_changes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_time_entry_request_targets: {
        Row: {
          created_at: string
          employee_id: string
          entry_id: string | null
          request_id: string
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          employee_id: string
          entry_id?: string | null
          request_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          employee_id?: string
          entry_id?: string | null
          request_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_time_entry_request_targets_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_time_entry_request_targets_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "tk_time_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_time_entry_request_targets_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: true
            referencedRelation: "tk_time_entry_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_time_entry_request_targets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tk_time_entry_requests: {
        Row: {
          approved_entry_id: string | null
          clock_in: string
          clock_out: string
          created_at: string
          employee_id: string
          id: string
          note: string | null
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          tenant_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          approved_entry_id?: string | null
          clock_in: string
          clock_out: string
          created_at?: string
          employee_id: string
          id?: string
          note?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          approved_entry_id?: string | null
          clock_in?: string
          clock_out?: string
          created_at?: string
          employee_id?: string
          id?: string
          note?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tk_time_entry_requests_approved_entry_id_fkey"
            columns: ["approved_entry_id"]
            isOneToOne: false
            referencedRelation: "tk_time_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_time_entry_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "tk_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tk_time_entry_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          tenant_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          tenant_id?: string | null
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          tenant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      work_order_photos: {
        Row: {
          created_at: string
          id: string
          path: string
          tenant_id: string | null
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          path: string
          tenant_id?: string | null
          work_order_id: string
        }
        Update: {
          created_at?: string
          id?: string
          path?: string
          tenant_id?: string | null
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_order_photos_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_order_photos_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      work_order_sms: {
        Row: {
          body: string
          created_at: string
          error: string | null
          id: string
          kind: string
          provider: string
          provider_message_id: string | null
          request_key: string
          sent_by: string | null
          status: string
          tenant_id: string | null
          to_number: string
          updated_at: string
          work_order_id: string
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          error?: string | null
          id?: string
          kind?: string
          provider?: string
          provider_message_id?: string | null
          request_key: string
          sent_by?: string | null
          status?: string
          tenant_id?: string | null
          to_number: string
          updated_at?: string
          work_order_id: string
        }
        Update: {
          body?: string
          created_at?: string
          error?: string | null
          id?: string
          kind?: string
          provider?: string
          provider_message_id?: string | null
          request_key?: string
          sent_by?: string | null
          status?: string
          tenant_id?: string | null
          to_number?: string
          updated_at?: string
          work_order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_order_sms_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_order_sms_work_order_id_fkey"
            columns: ["work_order_id"]
            isOneToOne: false
            referencedRelation: "work_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      work_orders: {
        Row: {
          activity_id: string | null
          address: string | null
          billing_email: string | null
          branch_id: string | null
          city: string | null
          contract_id: string | null
          created_at: string
          customer_id: string | null
          customer_name: string
          description: string | null
          distance_km: number | null
          email: string | null
          first_customer: boolean
          house_number: string | null
          id: string
          insurance_report_saved_at: string | null
          insurance_report_text: string | null
          no_answer_at: string | null
          no_intervention: boolean
          no_invoice: boolean
          not_needed: boolean
          not_needed_at: string | null
          not_needed_by: string | null
          not_needed_reason: string | null
          number: number | null
          paid_amount: number | null
          paid_at: string | null
          paid_method: string | null
          paid_terminal_ref: string | null
          phone: string | null
          postal_code: string | null
          project_id: string | null
          project_name: string | null
          quote_approved: boolean
          quote_pending: boolean
          received_at: string | null
          reopened_at: string | null
          scheduled_date: string | null
          scheduled_from: string | null
          scheduled_until: string | null
          signature: string | null
          signed_at: string | null
          signed_name: string | null
          signing_code: string | null
          site_city: string | null
          site_contact_name: string | null
          site_contact_phone: string | null
          site_house_number: string | null
          site_postal_code: string | null
          site_street: string | null
          sort_order: number
          source_mailbox_user_id: string | null
          source_message_id: string | null
          source_subject: string | null
          status: string
          street: string | null
          subcontract_auto: boolean
          syndicus: string | null
          technician_id: string | null
          tenant_id: string | null
          urgent: boolean
          use_site_address: boolean
          vat_number: string | null
          vat_rate: number
          warranty: boolean
          work_notes: string | null
        }
        ComputedFields: never
        Insert: {
          activity_id?: string | null
          address?: string | null
          billing_email?: string | null
          branch_id?: string | null
          city?: string | null
          contract_id?: string | null
          created_at?: string
          customer_id?: string | null
          customer_name?: string
          description?: string | null
          distance_km?: number | null
          email?: string | null
          first_customer?: boolean
          house_number?: string | null
          id?: string
          insurance_report_saved_at?: string | null
          insurance_report_text?: string | null
          no_answer_at?: string | null
          no_intervention?: boolean
          no_invoice?: boolean
          not_needed?: boolean
          not_needed_at?: string | null
          not_needed_by?: string | null
          not_needed_reason?: string | null
          number?: number | null
          paid_amount?: number | null
          paid_at?: string | null
          paid_method?: string | null
          paid_terminal_ref?: string | null
          phone?: string | null
          postal_code?: string | null
          project_id?: string | null
          project_name?: string | null
          quote_approved?: boolean
          quote_pending?: boolean
          received_at?: string | null
          reopened_at?: string | null
          scheduled_date?: string | null
          scheduled_from?: string | null
          scheduled_until?: string | null
          signature?: string | null
          signed_at?: string | null
          signed_name?: string | null
          signing_code?: string | null
          site_city?: string | null
          site_contact_name?: string | null
          site_contact_phone?: string | null
          site_house_number?: string | null
          site_postal_code?: string | null
          site_street?: string | null
          sort_order?: number
          source_mailbox_user_id?: string | null
          source_message_id?: string | null
          source_subject?: string | null
          status?: string
          street?: string | null
          subcontract_auto?: boolean
          syndicus?: string | null
          technician_id?: string | null
          tenant_id?: string | null
          urgent?: boolean
          use_site_address?: boolean
          vat_number?: string | null
          vat_rate?: number
          warranty?: boolean
          work_notes?: string | null
        }
        Update: {
          activity_id?: string | null
          address?: string | null
          billing_email?: string | null
          branch_id?: string | null
          city?: string | null
          contract_id?: string | null
          created_at?: string
          customer_id?: string | null
          customer_name?: string
          description?: string | null
          distance_km?: number | null
          email?: string | null
          first_customer?: boolean
          house_number?: string | null
          id?: string
          insurance_report_saved_at?: string | null
          insurance_report_text?: string | null
          no_answer_at?: string | null
          no_intervention?: boolean
          no_invoice?: boolean
          not_needed?: boolean
          not_needed_at?: string | null
          not_needed_by?: string | null
          not_needed_reason?: string | null
          number?: number | null
          paid_amount?: number | null
          paid_at?: string | null
          paid_method?: string | null
          paid_terminal_ref?: string | null
          phone?: string | null
          postal_code?: string | null
          project_id?: string | null
          project_name?: string | null
          quote_approved?: boolean
          quote_pending?: boolean
          received_at?: string | null
          reopened_at?: string | null
          scheduled_date?: string | null
          scheduled_from?: string | null
          scheduled_until?: string | null
          signature?: string | null
          signed_at?: string | null
          signed_name?: string | null
          signing_code?: string | null
          site_city?: string | null
          site_contact_name?: string | null
          site_contact_phone?: string | null
          site_house_number?: string | null
          site_postal_code?: string | null
          site_street?: string | null
          sort_order?: number
          source_mailbox_user_id?: string | null
          source_message_id?: string | null
          source_subject?: string | null
          status?: string
          street?: string | null
          subcontract_auto?: boolean
          syndicus?: string | null
          technician_id?: string | null
          tenant_id?: string | null
          urgent?: boolean
          use_site_address?: boolean
          vat_number?: string | null
          vat_rate?: number
          warranty?: boolean
          work_notes?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "work_orders_activity_id_fkey"
            columns: ["activity_id"]
            isOneToOne: false
            referencedRelation: "activities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_branch_id_fkey"
            columns: ["branch_id"]
            isOneToOne: false
            referencedRelation: "branches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "customer_projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_technician_id_fkey"
            columns: ["technician_id"]
            isOneToOne: false
            referencedRelation: "technicians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      delivery_stop_list: {
        Row: {
          city: string | null
          contact_person: string | null
          customer_name: string | null
          done_at: string | null
          has_delivery_address: boolean | null
          house_number: string | null
          id: string | null
          note: string | null
          position: number | null
          postal_code: string | null
          reorder_hint: boolean | null
          round_id: string | null
          status: string | null
          street: string | null
        }
        ComputedFields: never
        Insert: {
          city?: never
          contact_person?: string | null
          customer_name?: string | null
          done_at?: string | null
          has_delivery_address?: never
          house_number?: never
          id?: string | null
          note?: string | null
          position?: number | null
          postal_code?: never
          reorder_hint?: boolean | null
          round_id?: string | null
          status?: string | null
          street?: never
        }
        Update: {
          city?: never
          contact_person?: string | null
          customer_name?: string | null
          done_at?: string | null
          has_delivery_address?: never
          house_number?: never
          id?: string | null
          note?: string | null
          position?: number | null
          postal_code?: never
          reorder_hint?: boolean | null
          round_id?: string | null
          status?: string | null
          street?: never
        }
        Relationships: [
          {
            foreignKeyName: "delivery_stops_round_id_fkey"
            columns: ["round_id"]
            isOneToOne: false
            referencedRelation: "delivery_rounds"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      apply_price_index: { Args: { _pct: number }; Returns: Json }
      apply_trial_extras: { Args: { p_tenant: string }; Returns: undefined }
      attribution_invoices: {
        Args: { _after: string; _after_id: string; _limit: number }
        Returns: {
          created_at: string
          credit_for: string
          customer: Json
          customer_id: string
          due_date: string
          id: string
          issue_date: string
          kind: string
          lines: Json
          net: number
          number: string
          paid_amount: number
          paid_at: string
          sent_at: string
          status: string
          total: number
          updated_at: string
          vat: number
          vat_rate: number
          work_orders: Json
        }[]
      }
      auto_allocate_credit_note: {
        Args: { p_credit: string; p_date?: string }
        Returns: Json
      }
      backfill_credit_note_allocations: {
        Args: { p_dry_run?: boolean }
        Returns: Json
      }
      brussels_today: { Args: Record<PropertyKey, never>; Returns: string }
      claim_crew_password_invitation: {
        Args: { p_hash: string }
        Returns: string
      }
      claim_customer_portal_invitation: {
        Args: { p_hash: string }
        Returns: string
      }
      claim_employee_password_invitation: {
        Args: { p_hash: string }
        Returns: string
      }
      claim_intervention_geocode: {
        Args: { p_address: string; p_budget: number; p_key: string }
        Returns: string
      }
      close_subcontractor_work_orders: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      communication_actor_is_admin: {
        Args: { p_actor: string; p_tenant: string }
        Returns: boolean
      }
      communication_alert_ack: {
        Args: { p_source: string }
        Returns: undefined
      }
      communication_backfill_authorize: {
        Args: { p_from: string; p_source: string }
        Returns: undefined
      }
      communication_contact_bulk_candidates: {
        Args: { p_tenant: string }
        Returns: {
          customer_id: string
          evidence: string
          provenance: string
          valid_from: string
          value: string
        }[]
      }
      communication_contact_bulk_confirm: {
        Args: { p_by: string; p_tenant: string }
        Returns: number
      }
      communication_contact_map: {
        Args: {
          p_by: string
          p_customer: string
          p_kind: string
          p_tenant: string
          p_value: string
        }
        Returns: string
      }
      communication_contact_revoke: {
        Args: { p_by: string; p_mapping: string }
        Returns: undefined
      }
      communication_customer_has_contact: {
        Args: { p_customer: string; p_kind: string; p_value: string }
        Returns: boolean
      }
      communication_policy_save: {
        Args: {
          p_mail_allowlist: string[]
          p_recording_policy: boolean
          p_retention_days: number
          p_telavox_e164: string
          p_telavox_label: string
        }
        Returns: undefined
      }
      communication_recording_access: {
        Args: { p_actor: string; p_event: string }
        Returns: {
          allowed: boolean
          line: string
          reason: string
          recording_ref: string
          source_id: string
        }[]
      }
      communication_recording_outcome: {
        Args: {
          p_actor: string
          p_detail: string
          p_event: string
          p_outcome: string
        }
        Returns: undefined
      }
      communication_retention_purge: {
        Args: { p_tenant: string }
        Returns: number
      }
      communication_source_blockers: {
        Args: { p_source: string }
        Returns: string[]
      }
      communication_source_unverify: {
        Args: { p_code: string; p_source: string }
        Returns: undefined
      }
      communication_source_verify: {
        Args: {
          p_account: string
          p_by: string
          p_fingerprint?: string
          p_folder: string
          p_identity_e164?: string
          p_identity_method?: string
          p_provider: string
          p_tenant: string
        }
        Returns: string
      }
      communication_sync_commit: {
        Args: {
          p_backfill_done?: boolean
          p_cursor: string
          p_events: Json
          p_removed: string[]
          p_seen: number
          p_skipped: number
          p_source: string
        }
        Returns: Json
      }
      communication_sync_fail: {
        Args: { p_code: string; p_reset_cursor?: boolean; p_source: string }
        Returns: undefined
      }
      communication_sync_set: {
        Args: { p_enabled: boolean }
        Returns: undefined
      }
      company_settings: {
        Args: Record<PropertyKey, never>
        Returns: {
          accountant_email: string
          base_address: string
          brand_style: Json | null
          company_bic: string | null
          company_city: string | null
          company_email: string | null
          company_house_number: string | null
          company_iban: string | null
          company_logo: string | null
          company_name: string
          company_phone: string | null
          company_postal_code: string | null
          company_street: string | null
          company_terms_name: string | null
          company_terms_pdf: string | null
          company_vat: string
          company_website: string | null
          dashboard_product_groups: string[] | null
          disabled_modules: string[]
          document_layout: Json | null
          id: number
          insurance_report_ai_denial: Json | null
          invoice_prefix: string
          invoice_year_series: boolean
          km_rate: number
          mailbox_appointment: string | null
          mailbox_general: string | null
          mailbox_invoice: string | null
          newsletter_ai_denial: Json | null
          next_invoice_number: number
          next_quote_number: number
          payment_days: number
          peppol_active: boolean
          peppol_webhook_secret: string | null
          ponto_client_ciphertext: string | null
          ponto_last_sync: string | null
          portal_automations: NonNullable<Json>
          profile_fallback: boolean
          tenant_id: string | null
          terms_text: string | null
          vat_exempt: boolean
        }[]
        SetofOptions: {
          from: "*"
          to: "settings"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      convert_approved_quote: { Args: { p_id: string }; Returns: string }
      create_contract_completion_invoice: {
        Args: {
          p_customer: Json
          p_lines: Json
          p_net: number
          p_reference: string
          p_total: number
          p_vat: number
          p_vat_rate: number
          p_work_order: string
        }
        Returns: string
      }
      create_numbered_invoice: {
        Args: {
          p_contract_reference?: string
          p_credit_for?: string
          p_customer: Json
          p_due_date: string
          p_issue_date: string
          p_kind?: string
          p_lines: Json
          p_net: number
          p_paid_amount: number
          p_total: number
          p_vat: number
          p_vat_rate: number
          p_work_order_id: string
        }
        Returns: {
          accountant_sent_at: string | null
          auto_send_started_at: string | null
          contract_id: string | null
          contract_reference: string | null
          created_at: string
          credit_for: string | null
          credit_for_fin_invoice_id: string | null
          credit_origin_date: string | null
          credit_origin_number: string | null
          customer: NonNullable<Json>
          delivery_lock_until: string | null
          due_date: string
          extra_work_order_ids: string[]
          id: string
          issue_date: string
          issue_review: string | null
          issue_review_at: string | null
          issue_review_by: string | null
          issue_review_note: string | null
          kind: string
          lines: NonNullable<Json>
          net: number
          note: string | null
          number: string
          okioki_sent_at: string | null
          paid_amount: number
          paid_at: string | null
          pdf_sent_at: string | null
          peppol_sent_at: string | null
          post_error: string | null
          post_reference: string | null
          post_requested_at: string | null
          post_sent_at: string | null
          send_error: string | null
          sent_at: string | null
          sent_to: string | null
          sent_via: string | null
          service_dates: Json | null
          service_end: string | null
          service_start: string | null
          status: string
          tenant_id: string | null
          total: number
          updated_at: string
          vat: number
          vat_rate: number
          work_order_id: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invoices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_service_invoice: {
        Args: {
          p_contract_reference?: string
          p_customer: Json
          p_lines: Json
          p_net: number
          p_note?: string
          p_paid_amount: number
          p_payment_days: number
          p_service?: Json
          p_total: number
          p_vat: number
          p_vat_rate: number
          p_work_order_ids: string[]
        }
        Returns: {
          accountant_sent_at: string | null
          auto_send_started_at: string | null
          contract_id: string | null
          contract_reference: string | null
          created_at: string
          credit_for: string | null
          credit_for_fin_invoice_id: string | null
          credit_origin_date: string | null
          credit_origin_number: string | null
          customer: NonNullable<Json>
          delivery_lock_until: string | null
          due_date: string
          extra_work_order_ids: string[]
          id: string
          issue_date: string
          issue_review: string | null
          issue_review_at: string | null
          issue_review_by: string | null
          issue_review_note: string | null
          kind: string
          lines: NonNullable<Json>
          net: number
          note: string | null
          number: string
          okioki_sent_at: string | null
          paid_amount: number
          paid_at: string | null
          pdf_sent_at: string | null
          peppol_sent_at: string | null
          post_error: string | null
          post_reference: string | null
          post_requested_at: string | null
          post_sent_at: string | null
          send_error: string | null
          sent_at: string | null
          sent_to: string | null
          sent_via: string | null
          service_dates: Json | null
          service_end: string | null
          service_start: string | null
          status: string
          tenant_id: string | null
          total: number
          updated_at: string
          vat: number
          vat_rate: number
          work_order_id: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invoices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      crew_activities: {
        Args: Record<PropertyKey, never>
        Returns: {
          created_at: string
          description: string | null
          hourly_rate: number | null
          id: string
          name: string
          no_intervention_fee: number
          tenant_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "activities"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      crew_add_material: {
        Args: { _product: string; _quantity: number; _work_order: string }
        Returns: string
      }
      crew_execute_work_order: {
        Args: { _id: string; _patch: Json }
        Returns: undefined
      }
      crew_file_work_order: { Args: { _name: string }; Returns: string }
      crew_hides_contact: { Args: Record<PropertyKey, never>; Returns: boolean }
      crew_hides_prices: { Args: Record<PropertyKey, never>; Returns: boolean }
      crew_is_restricted: { Args: Record<PropertyKey, never>; Returns: boolean }
      crew_materials: {
        Args: { _work_order: string }
        Returns: {
          created_at: string
          from_crew_stock: boolean
          id: string
          name: string
          product_id: string | null
          quantity: number
          stock_technician_id: string | null
          tenant_id: string | null
          unit: string
          unit_price: number
          work_order_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "materials"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      crew_owns_work_order: {
        Args: { _id: string; _open?: boolean }
        Returns: boolean
      }
      crew_product_allowed: { Args: { p_product: string }; Returns: boolean }
      crew_products: {
        Args: Record<PropertyKey, never>
        Returns: {
          admin_only: boolean
          alias: string | null
          created_at: string
          description: string
          id: string
          name: string
          photo_paths: string[]
          price: number
          tenant_id: string | null
          unit: string
        }[]
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      crew_reads_ground_plan_file: { Args: { _name: string }; Returns: boolean }
      crew_remove_material: { Args: { _id: string }; Returns: undefined }
      crew_serves_customer: { Args: { _customer: string }; Returns: boolean }
      crew_work_orders: {
        Args: Record<PropertyKey, never>
        Returns: {
          activity_id: string | null
          address: string | null
          billing_email: string | null
          branch_id: string | null
          city: string | null
          contract_id: string | null
          created_at: string
          customer_id: string | null
          customer_name: string
          description: string | null
          distance_km: number | null
          email: string | null
          first_customer: boolean
          house_number: string | null
          id: string
          insurance_report_saved_at: string | null
          insurance_report_text: string | null
          no_answer_at: string | null
          no_intervention: boolean
          no_invoice: boolean
          not_needed: boolean
          not_needed_at: string | null
          not_needed_by: string | null
          not_needed_reason: string | null
          number: number | null
          paid_amount: number | null
          paid_at: string | null
          paid_method: string | null
          paid_terminal_ref: string | null
          phone: string | null
          postal_code: string | null
          project_id: string | null
          project_name: string | null
          quote_approved: boolean
          quote_pending: boolean
          received_at: string | null
          reopened_at: string | null
          scheduled_date: string | null
          scheduled_from: string | null
          scheduled_until: string | null
          signature: string | null
          signed_at: string | null
          signed_name: string | null
          signing_code: string | null
          site_city: string | null
          site_contact_name: string | null
          site_contact_phone: string | null
          site_house_number: string | null
          site_postal_code: string | null
          site_street: string | null
          sort_order: number
          source_mailbox_user_id: string | null
          source_message_id: string | null
          source_subject: string | null
          status: string
          street: string | null
          subcontract_auto: boolean
          syndicus: string | null
          technician_id: string | null
          tenant_id: string | null
          urgent: boolean
          use_site_address: boolean
          vat_number: string | null
          vat_rate: number
          warranty: boolean
          work_notes: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "work_orders"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      current_tenant_id: { Args: Record<PropertyKey, never>; Returns: string }
      customer_identity: {
        Args: { c: string; h: string; n: string; p: string; s: string }
        Returns: string
      }
      default_tenant_id: { Args: Record<PropertyKey, never>; Returns: string }
      delete_unsent_invoice: {
        Args: { _invoice_id: string }
        Returns: undefined
      }
      delivery_assignees: { Args: Record<PropertyKey, never>; Returns: Json }
      delivery_copy_targets: { Args: Record<PropertyKey, never>; Returns: Json }
      delivery_recipients: { Args: { _tenant: string }; Returns: Json }
      delivery_round_copy: {
        Args: {
          _employee: string
          _name: string
          _source: string
          _target: string
        }
        Returns: string
      }
      delivery_round_order: {
        Args: { _round: string; _stops: string[] }
        Returns: number
      }
      delivery_round_save: {
        Args: {
          _customers: string[]
          _employee: string
          _name: string
          _round: string
        }
        Returns: string
      }
      delivery_stop_address: {
        Args: {
          _city: string
          _house_number: string
          _postal_code: string
          _stop: string
          _street: string
        }
        Returns: undefined
      }
      delivery_stop_contact: {
        Args: { _contact: string; _stop: string }
        Returns: undefined
      }
      delivery_stop_report: {
        Args: { _note: string; _status: string; _stop: string }
        Returns: undefined
      }
      ensure_approved_quote_task: { Args: { p_id: string }; Returns: string }
      fin_active_control_account: {
        Args: { _company: string; _direction: string }
        Returns: string
      }
      fin_allocate_waiting_bank: {
        Args: { _allocations: Json; _transaction: string }
        Returns: Json
      }
      fin_bank_link_status: {
        Args: { _company: string; _invoice?: string }
        Returns: {
          bank_linked: number
          bank_over: number
          bank_rest: number
          card_dates: string[]
          card_paid: number
          cash_paid: number
          cash_rest: number
          cent_diff: number
          credited: number
          customer_paid: number
          historic: boolean
          invoice_id: string
          local_invoice_id: string
          payment_diff: number
          total: number
          uncertain: boolean
          wb_method: string
          wb_numbers: string
          wb_paid: number
          wb_paid_at: string
        }[]
      }
      fin_bank_part_reference: {
        Args: { _allocated: number; _parts: number; _transaction: string }
        Returns: string
      }
      fin_book_reconciled_purchase_tx: {
        Args: { _tx: string }
        Returns: string
      }
      fin_book_reconciled_sales_tx: { Args: { _tx: string }; Returns: string }
      fin_capitalize_invoice_line: {
        Args: {
          _asset_account: string
          _life: number
          _line: string
          _name: string
          _residual?: number
          _start: string
        }
        Returns: string
      }
      fin_capitalize_purchase_line: {
        Args: {
          _asset_account: string
          _life: number
          _line_index: number
          _name: string
          _purchase: string
          _residual?: number
          _start: string
        }
        Returns: string
      }
      fin_claim_difference_entry: {
        Args: {
          _amount: number
          _entry: string
          _invoice: string
          _transaction: string
        }
        Returns: string
      }
      fin_claim_payment_difference: {
        Args: { _entry: string; _invoice: string }
        Returns: string
      }
      fin_gross_in_description: {
        Args: { _description: string; _gross: number }
        Returns: boolean
      }
      fin_hold_disputed_receipt: {
        Args: {
          _gross: number
          _invoice: string
          _note: string
          _transaction: string
        }
        Returns: Json
      }
      fin_import_ponto_receipts: {
        Args: { _company: string; _keys: string[] }
        Returns: Json
      }
      fin_is_card_receipt: {
        Args: { _counterparty: string; _description: string }
        Returns: boolean
      }
      fin_is_difference_account: {
        Args: { _account: string; _company: string }
        Returns: boolean
      }
      fin_journal_summary: {
        Args: { _company: string; _until: string }
        Returns: {
          account: string
          credit: number
          debit: number
          entry_date: string
          source: string
        }[]
      }
      fin_link_manual_bank: {
        Args: { _invoice: string; _mode: string; _transaction: string }
        Returns: Json
      }
      fin_link_purchase_bank: {
        Args: { _mode?: string; _purchase: string; _transaction: string }
        Returns: Json
      }
      fin_local_invoice_id: {
        Args: {
          _normalize?: boolean
          _number: string
          _source_ref: string
          _tenant: string
        }
        Returns: string
      }
      fin_manual_bank_amounts: {
        Args: {
          _amount: number
          _direction: string
          _mode: string
          _paid: number
          _total: number
        }
        Returns: Json
      }
      fin_offset_credit_note: {
        Args: {
          _amount: number
          _credit: string
          _date?: string
          _invoice: string
        }
        Returns: Json
      }
      fin_payment_difference_candidates: {
        Args: { _company: string }
        Returns: {
          account: string
          amount: number
          description: string
          entry_date: string
          entry_id: string
        }[]
      }
      fin_ponto_key_reserved: { Args: { _key: string }; Returns: boolean }
      fin_ponto_receipts_pending: {
        Args: { _company: string }
        Returns: {
          amount: number
          bank_account: string
          counterpart_name: string
          execution_date: string
          remittance: string
          state: string
          transaction_key: string
        }[]
      }
      fin_post_entry: {
        Args: {
          _company: string
          _date: string
          _description: string
          _journal: string
          _lines: Json
          _reference: string
          _source: string
          _source_ref: string
        }
        Returns: string
      }
      fin_reconcile_bank: {
        Args: {
          _bank_account: string
          _counter_account: string
          _gross?: number
          _invoice: string
          _transaction: string
        }
        Returns: Json
      }
      fin_reconcile_bank_multi: {
        Args: {
          _bank_account: string
          _counter_account: string
          _gross?: number
          _invoices: string[]
          _transaction: string
        }
        Returns: Json
      }
      fin_release_payment_difference: {
        Args: { _difference: string }
        Returns: Json
      }
      fin_release_receipt_review: {
        Args: { _id: string; _note: string }
        Returns: undefined
      }
      fin_restore_archive: { Args: { _data: Json }; Returns: Json }
      fin_review_overpayment: {
        Args: { _id: string; _note: string }
        Returns: undefined
      }
      fin_settle_paid_gross: {
        Args: { _allocations: Json; _gross: number; _transaction: string }
        Returns: Json
      }
      fin_settle_paid_invoice: {
        Args: {
          _bank_account: string
          _counter_account: string
          _gross?: number
          _invoice: string
          _transaction: string
        }
        Returns: string
      }
      fin_settle_paid_invoices: {
        Args: {
          _bank_account: string
          _counter_account: string
          _gross?: number
          _invoices: string[]
          _transaction: string
        }
        Returns: string
      }
      fin_settle_paid_with_booked_difference: {
        Args: {
          _existing_entry: string
          _invoice: string
          _transaction: string
        }
        Returns: Json
      }
      fin_settle_paid_with_overpayment: {
        Args: {
          _account: string
          _excess: number
          _fee_confirmed?: boolean
          _gross: number
          _invoice: string
          _transaction: string
        }
        Returns: Json
      }
      fin_split_bank_payment: {
        Args: { _allocations: Json; _transaction: string }
        Returns: Json
      }
      fin_undo_bank_allocations: {
        Args: { _transaction: string }
        Returns: Json
      }
      fin_undo_invoice_bank: { Args: { _transaction: string }; Returns: Json }
      fin_undo_purchase_bank: { Args: { _transaction: string }; Returns: Json }
      forward_external_appointment: {
        Args: { p_id: string; p_instruction: string }
        Returns: string
      }
      has_any_app_role: { Args: Record<PropertyKey, never>; Returns: boolean }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      historic_rebill: {
        Args: {
          p_bank_tx: string
          p_confirm_switch: boolean
          p_credit: string
          p_idempotency_key: string
          p_original: string
          p_replacement: string
          p_source_customer: string
          p_surplus_amount: number
          p_surplus_invoice: string
          p_target_customer: string
        }
        Returns: Json
      }
      historic_rebill_with_evidence: {
        Args: {
          p_bank_tx: string
          p_confirm_receipt: boolean
          p_confirm_switch: boolean
          p_credit: string
          p_evidence_amount: number
          p_evidence_document: string
          p_evidence_reference: string
          p_idempotency_key: string
          p_original: string
          p_receipt_mode: string
          p_replacement: string
          p_source_customer: string
          p_surplus_amount: number
          p_surplus_invoice: string
          p_target_customer: string
        }
        Returns: Json
      }
      home_tenant_id: { Args: Record<PropertyKey, never>; Returns: string }
      ingest_purchase_document: {
        Args: { p_attachment_key?: string; p_document: Json }
        Returns: Json
      }
      invite_customer_appointment: {
        Args: { p_id: string; p_instruction: string; p_slots: Json }
        Returns: string
      }
      invoice_sales_order: {
        Args: { p_id: string }
        Returns: {
          id: string
          number: string
        }[]
      }
      is_admin_or_marketing: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      is_global_admin: { Args: { _user_id: string }; Returns: boolean }
      is_platform_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      link_bank_transaction: {
        Args: { p_invoice_id: string; p_transaction_key: string }
        Returns: number
      }
      link_credit_note_origin: {
        Args: { p_credit: string; p_fin_invoice: string }
        Returns: Json
      }
      login_email: { Args: { p_name: string }; Returns: string }
      my_company_ids: { Args: Record<PropertyKey, never>; Returns: string[] }
      my_crew_sees_signed: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      my_document_mode: { Args: Record<PropertyKey, never>; Returns: string }
      my_portal_customer_id: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      my_technician_id: { Args: Record<PropertyKey, never>; Returns: string }
      my_tenant: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          is_home: boolean
          locked_modules: string[]
          name: string
        }[]
      }
      my_tenant_options: { Args: Record<PropertyKey, never>; Returns: string[] }
      next_invoice_number: { Args: Record<PropertyKey, never>; Returns: string }
      next_quote_number: { Args: Record<PropertyKey, never>; Returns: string }
      next_tenant_number: {
        Args: { p_name: string; p_tenant: string }
        Returns: number
      }
      offset_purchase_credit_note: {
        Args: {
          p_amount: number
          p_credit: string
          p_invoice: string
          p_replace_payment_file?: boolean
        }
        Returns: Json
      }
      owns_company: { Args: { _company: string }; Returns: boolean }
      owns_competitor: { Args: { _c: string }; Returns: boolean }
      owns_fin_invoice: { Args: { _inv: string }; Returns: boolean }
      photo_overview: {
        Args: Record<PropertyKey, never>
        Returns: {
          city: string
          created_at: string
          customer_name: string
          id: string
          number: number
          path: string
          scheduled_date: string
          task_description: string
          work_notes: string
          work_order_id: string
        }[]
      }
      platform_add_admin: { Args: { p_user: string }; Returns: undefined }
      platform_admin_list: {
        Args: Record<PropertyKey, never>
        Returns: {
          company_login: boolean
          created_at: string
          user_id: string
        }[]
      }
      platform_create_tenant: {
        Args: { p_contact_email: string; p_name: string }
        Returns: string
      }
      platform_document_modes: {
        Args: Record<PropertyKey, never>
        Returns: {
          document_mode: string
          id: string
        }[]
      }
      platform_enter_tenant: { Args: { p_id: string }; Returns: undefined }
      platform_import_trial: {
        Args: { p_hash: string; p_payload: Json }
        Returns: string
      }
      platform_leave_tenant: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      platform_me: {
        Args: Record<PropertyKey, never>
        Returns: {
          company_login: boolean
          is_admin: boolean
          tenant_id: string
          tenant_name: string
        }[]
      }
      platform_remove_admin: { Args: { p_user: string }; Returns: undefined }
      platform_set_document_mode: {
        Args: { p_id: string; p_mode: string }
        Returns: undefined
      }
      platform_set_tenant_options: {
        Args: { p_id: string; p_options_off: string[] }
        Returns: undefined
      }
      platform_tenant_options: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          options_off: string[]
        }[]
      }
      platform_tenants: {
        Args: Record<PropertyKey, never>
        Returns: {
          contact_email: string
          created_at: string
          id: string
          is_home: boolean
          locked_modules: string[]
          logins: number
          name: string
          status: string
        }[]
      }
      platform_trial_imports: {
        Args: Record<PropertyKey, never>
        Returns: {
          customers: number
          products: number
          stock_balance: number
          stock_moves: number
          suppliers: number
          tenant_id: string
        }[]
      }
      platform_update_tenant: {
        Args: { p_id: string; p_locked_modules: string[]; p_status: string }
        Returns: undefined
      }
      purchase_paid_amount: {
        Args: {
          p: Omit<
            Database["public"]["Tables"]["purchase_invoices"]["Row"],
            Database["public"]["Tables"]["purchase_invoices"]["ComputedFields"]
          >
        }
        Returns: number
      }
      purchase_payment_state: {
        Args: Record<PropertyKey, never>
        Returns: {
          credited: number
          id: string
          paid: number
        }[]
      }
      reconcile_purchase_payment: {
        Args: {
          p_amount: number
          p_date: string
          p_id: string
          p_key: string
          p_ref: string
        }
        Returns: boolean
      }
      reconcile_sales_payment: {
        Args: {
          p_amount: number
          p_date: string
          p_id: string
          p_key: string
          p_ref: string
        }
        Returns: boolean
      }
      record_newsletter_consent: {
        Args: {
          p_customer_id: string
          p_evidence: string
          p_hash: string
          p_status: string
        }
        Returns: undefined
      }
      respond_appointment: {
        Args: {
          p_accept?: boolean
          p_date?: string
          p_from?: string
          p_token: string
          p_until?: string
        }
        Returns: string
      }
      respond_appointment_options: {
        Args: {
          p_action: string
          p_choice?: number
          p_slots?: Json
          p_token: string
        }
        Returns: string
      }
      reverse_credit_note_allocation: {
        Args: { p_allocation_id: string; p_reason?: string }
        Returns: Json
      }
      review_completed_work_orders: {
        Args: { _after: string; _after_id: string; _limit: number }
        Returns: {
          completed_at: string
          customer_name: string
          email: string
          id: string
        }[]
      }
      review_invoice_issue: {
        Args: { p_invoice: string; p_issued: boolean; p_note: string }
        Returns: undefined
      }
      same_invoice_customer: { Args: { a: Json; b: Json }; Returns: boolean }
      save_sales_order: {
        Args: {
          p_customer_id: string
          p_id: string
          p_lines: Json
          p_note: string
          p_status: string
        }
        Returns: string
      }
      settle_credit_note: {
        Args: {
          p_amount: number
          p_bank_tx_id?: string
          p_credit: string
          p_date: string
          p_idempotency_key?: string
          p_invoice: string
        }
        Returns: number
      }
      settle_credit_note_to_fin_invoice: {
        Args: {
          p_amount: number
          p_credit: string
          p_date?: string
          p_fin_invoice: string
          p_idempotency_key?: string
        }
        Returns: number
      }
      stock_balances: {
        Args: Record<PropertyKey, never>
        Returns: {
          product_id: string
          quantity: number
        }[]
      }
      storage_rel_name: { Args: { p_name: string }; Returns: string }
      take_invoice_number: {
        Args: { p_issue: string; p_tenant: string }
        Returns: string
      }
      tech_reopen_work_order: { Args: { _id: string }; Returns: undefined }
      tk_admin_time_entry: {
        Args: {
          p_action: string
          p_actor: string
          p_confirmed?: boolean
          p_employee: string
          p_entry: string
          p_expect_in: string
          p_expect_out: string
          p_in: string
          p_out: string
          p_reason: string
        }
        Returns: Json
      }
      tk_clock_allowed: { Args: { p_employee_id: string }; Returns: boolean }
      tk_clock_employee: {
        Args: { p_action: string; p_employee_id: string }
        Returns: Json
      }
      tk_clock_employee_checked: {
        Args: { p_action: string; p_channel: string; p_employee_id: string }
        Returns: Json
      }
      tk_clock_settings_state: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      tk_cutover_activate: {
        Args: {
          p_actor: string
          p_confirmation: string
          p_files: Json
          p_run: string
          p_target_fingerprint: string
        }
        Returns: Json
      }
      tk_cutover_check: { Args: { t: string }; Returns: Json }
      tk_cutover_preflight: { Args: Record<PropertyKey, never>; Returns: Json }
      tk_entry_until: { Args: { p_in: string; p_out: string }; Returns: string }
      tk_import_actor_guard: { Args: { p_actor: string }; Returns: string }
      tk_import_apply: {
        Args: {
          p_actor: string
          p_category: string
          p_plan_hash: string
          p_rows: Json
          p_source_hash: string
        }
        Returns: Json
      }
      tk_import_check_authors: {
        Args: { p_actor: string; p_authors: Json }
        Returns: undefined
      }
      tk_import_check_order: {
        Args: { p_category: string; p_kind: string; p_tenant: string }
        Returns: undefined
      }
      tk_import_delete_rows: {
        Args: { p_run: string; p_table: string; p_tenant: string }
        Returns: number
      }
      tk_import_entry_hash: { Args: { p: Json }; Returns: string }
      tk_import_entry_hashes: {
        Args: { p_actor: string; p_ids: string[] }
        Returns: Json
      }
      tk_import_exclude: {
        Args: {
          p_actor: string
          p_confirmation: string
          p_plan_hash: string
          p_rows: Json
          p_source_hash: string
        }
        Returns: Json
      }
      tk_import_file_reserve: {
        Args: {
          p_actor: string
          p_document: string
          p_path: string
          p_run: string
          p_sha256: string
          p_size: number
        }
        Returns: Json
      }
      tk_import_file_settle: {
        Args: { p_actor: string; p_object_id: string; p_reservation: string }
        Returns: Json
      }
      tk_import_file_state: { Args: Record<PropertyKey, never>; Returns: Json }
      tk_import_fingerprint_of: { Args: { p_tenant: string }; Returns: string }
      tk_import_guard: { Args: Record<PropertyKey, never>; Returns: string }
      tk_import_paid_basis: {
        Args: { p_row: Json; p_tenant: string }
        Returns: Json
      }
      tk_import_patch_row: {
        Args: {
          p_expect: string
          p_key: string
          p_set: Json
          p_table: string
          p_tenant: string
        }
        Returns: Json
      }
      tk_import_patchable: { Args: { p_table: string }; Returns: string[] }
      tk_import_read_row: {
        Args: { p_key: string; p_table: string; p_tenant: string }
        Returns: Json
      }
      tk_import_reconcile: {
        Args: {
          p_actor: string
          p_category: string
          p_changes: Json
          p_plan_hash: string
          p_source_hash: string
        }
        Returns: Json
      }
      tk_import_record_dry_run: {
        Args: {
          p_actor: string
          p_blockers: number
          p_held: number
          p_plan_hash: string
          p_proof: Json
          p_source_hash: string
          p_summary: Json
          p_target_fingerprint: string
          p_to_insert: number
        }
        Returns: Json
      }
      tk_import_rollback: {
        Args: { p_confirmation: string; p_run: string }
        Returns: Json
      }
      tk_import_row_key: { Args: { p_table: string; r: Json }; Returns: string }
      tk_import_snapshot: { Args: { p_data: Json }; Returns: Json }
      tk_import_state: { Args: Record<PropertyKey, never>; Returns: Json }
      tk_import_tables: { Args: Record<PropertyKey, never>; Returns: string[] }
      tk_import_target_columns: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      tk_import_target_fingerprint: {
        Args: { p_actor: string }
        Returns: string
      }
      tk_import_verified_admins: { Args: { p_actor: string }; Returns: Json }
      tk_leave_conflicts: {
        Args: {
          p_employee: string
          p_end: string
          p_start: string
          p_type: string
        }
        Returns: Json
      }
      tk_list_clock_access: {
        Args: Record<PropertyKey, never>
        Returns: {
          active: boolean
          allowed: boolean
          decided: boolean
          employee_id: string
          ends_on: string
          has_login: boolean
          last_clock_in: string
          name: string
          open_clock_in: string
          status: string
          suggested: boolean
        }[]
      }
      tk_list_clock_access_events: {
        Args: { p_employee_id: string }
        Returns: {
          action: string
          by_admin: boolean
          created_at: string
          detail: string
          employee_id: string
          ends_on: string
          id: string
        }[]
      }
      tk_my_clock: { Args: { p_action: string }; Returns: Json }
      tk_my_contracts: {
        Args: Record<PropertyKey, never>
        Returns: {
          body: string
          contract_type: string
          created_at: string
          employee_signed_at: string
          employee_signed_name: string
          employer_signed_at: string
          employer_signed_name: string
          ends_on: string
          id: string
          job_title: string
          starts_on: string
          status: string
        }[]
      }
      tk_my_document_file: {
        Args: { p_document_id: string }
        Returns: {
          file_name: string
          storage_path: string
        }[]
      }
      tk_my_documents: {
        Args: Record<PropertyKey, never>
        Returns: {
          created_at: string
          document_type: string
          expires_on: string
          file_name: string
          file_size: number
          id: string
          mime_type: string
          title: string
        }[]
      }
      tk_my_employee_id: { Args: Record<PropertyKey, never>; Returns: string }
      tk_my_execute_work_order: {
        Args: { p_patch: Json; p_work_order_id: string }
        Returns: undefined
      }
      tk_my_hours: {
        Args: { p_from: string; p_to: string }
        Returns: {
          clock_in: string
          clock_out: string
          id: string
        }[]
      }
      tk_my_shared_object: { Args: { p_name: string }; Returns: boolean }
      tk_my_switch_crew: { Args: { p_technician_id: string }; Returns: boolean }
      tk_my_work: { Args: Record<PropertyKey, never>; Returns: Json }
      tk_record_employee_incident: {
        Args: {
          p_admin: string
          p_date: string
          p_employee: string
          p_end: string
          p_id: string
          p_minutes: number
          p_observation: string
          p_send: boolean
          p_type: string
        }
        Returns: string
      }
      tk_review_leave_request: {
        Args: {
          p_action: string
          p_admin: string
          p_confirmed?: boolean
          p_id: string
          p_note: string
        }
        Returns: Json
      }
      tk_review_time_entry_request: {
        Args: {
          p_action: string
          p_actor: string
          p_confirmed?: boolean
          p_id: string
          p_note: string
        }
        Returns: Json
      }
      tk_send_employee_incident: {
        Args: { p_admin: string; p_id: string }
        Returns: string
      }
      tk_set_clock_access: {
        Args: {
          p_allowed: boolean
          p_close_at: string
          p_employee_id: string
          p_ends_on: string
          p_note: string
          p_open_shift: string
        }
        Returns: Json
      }
      tk_set_clock_writer: {
        Args: { p_confirmation: string; p_writer: string }
        Returns: undefined
      }
      tk_set_employee_marketing: {
        Args: { p_employee_id: string; p_enabled: boolean }
        Returns: undefined
      }
      tk_set_kiosk_clock_enforcement: {
        Args: { p_enabled: boolean; p_undecided: number }
        Returns: undefined
      }
      tk_submit_leave_request: {
        Args: {
          p_available_minutes?: number
          p_document?: Json
          p_employee: string
          p_end: string
          p_hours: number
          p_id: string
          p_note: string
          p_start: string
          p_type: string
        }
        Returns: Json
      }
      tk_submit_time_entry_request: {
        Args: {
          p_employee: string
          p_entry?: string
          p_id: string
          p_in: string
          p_note: string
          p_out: string
        }
        Returns: Json
      }
      tk_time_entry_check: {
        Args: {
          p_action: string
          p_actor: string
          p_employee: string
          p_entry: string
          p_expect_in: string
          p_expect_out: string
          p_in: string
          p_out: string
        }
        Returns: Json
      }
      tk_time_entry_write: {
        Args: {
          p_action: string
          p_actor: string
          p_confirmed: boolean
          p_employee: string
          p_entry: string
          p_expect_in: string
          p_expect_out: string
          p_in: string
          p_out: string
          p_reason: string
          p_request: string
        }
        Returns: Json
      }
      undo_purchase_credit_offset: {
        Args: { p_allocation: string }
        Returns: Json
      }
      unsubscribe_newsletter: { Args: { p_hash: string }; Returns: boolean }
      work_order_service_days: {
        Args: { p_work_order: string }
        Returns: {
          day_from: string
          day_to: string
        }[]
      }
    }
    Enums: {
      app_role: "admin" | "technician" | "marketing" | "customer"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "technician", "marketing", "customer"],
    },
  },
} as const
