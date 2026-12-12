import { createClient } from "@supabase/supabase-js";

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  "https://rrqnzphqrizsjldgeoap.supabase.co";

const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJycW56cGhxcml6c2psZGdlb2FwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3NzQ4NDAsImV4cCI6MjExMTM1MDg0MH0.TkHI04wjUoKg9XJ0CfPtcWW5I89bYvGGKaFUZteydRs";

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
