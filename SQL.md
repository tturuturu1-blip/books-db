\-- WARNING: This schema is for context only and is not meant to be run.

\-- Table order and constraints may not be valid for execution.



CREATE TABLE public.books (

&#x20; id text NOT NULL,

&#x20; user\_id uuid NOT NULL,

&#x20; cabinet text NOT NULL,

&#x20; slot integer NOT NULL,

&#x20; title text,

&#x20; author text,

&#x20; color text,

&#x20; pattern text,

&#x20; cover text,

&#x20; spine\_image text,

&#x20; rating integer DEFAULT 0,

&#x20; genres ARRAY DEFAULT '{}'::text\[],

&#x20; tags ARRAY DEFAULT '{}'::text\[],

&#x20; series text,

&#x20; subseries text,

&#x20; volume integer DEFAULT 0,

&#x20; year text,

&#x20; country text,

&#x20; format text,

&#x20; start\_date text,

&#x20; end\_date text,

&#x20; annotation text,

&#x20; summary text,

&#x20; timeline text,

&#x20; world\_map text,

&#x20; impressions jsonb DEFAULT '\[]'::jsonb,

&#x20; quotes jsonb DEFAULT '\[]'::jsonb,

&#x20; characters jsonb DEFAULT '\[]'::jsonb,

&#x20; terms jsonb DEFAULT '\[]'::jsonb,

&#x20; daily\_progress jsonb DEFAULT '{}'::jsonb,

&#x20; created\_at timestamp with time zone DEFAULT now(),

&#x20; updated\_at timestamp with time zone DEFAULT now(),

&#x20; CONSTRAINT books\_pkey PRIMARY KEY (id),

&#x20; CONSTRAINT books\_user\_id\_fkey FOREIGN KEY (user\_id) REFERENCES auth.users(id)

);

CREATE TABLE public.collections (

&#x20; id text NOT NULL,

&#x20; user\_id uuid NOT NULL,

&#x20; name text,

&#x20; books ARRAY DEFAULT '{}'::text\[],

&#x20; updated\_at timestamp with time zone DEFAULT now(),

&#x20; CONSTRAINT collections\_pkey PRIMARY KEY (id),

&#x20; CONSTRAINT collections\_user\_id\_fkey FOREIGN KEY (user\_id) REFERENCES auth.users(id)

);

CREATE TABLE public.wishlists (

&#x20; id text NOT NULL,

&#x20; user\_id uuid NOT NULL,

&#x20; name text,

&#x20; books jsonb DEFAULT '\[]'::jsonb,

&#x20; completed jsonb DEFAULT '\[]'::jsonb,

&#x20; updated\_at timestamp with time zone DEFAULT now(),

&#x20; CONSTRAINT wishlists\_pkey PRIMARY KEY (id),

&#x20; CONSTRAINT wishlists\_user\_id\_fkey FOREIGN KEY (user\_id) REFERENCES auth.users(id)

);

CREATE TABLE public.user\_settings (

&#x20; user\_id uuid NOT NULL,

&#x20; goal\_books integer DEFAULT 0,

&#x20; theme text DEFAULT 'light'::text,

&#x20; CONSTRAINT user\_settings\_pkey PRIMARY KEY (user\_id),

&#x20; CONSTRAINT user\_settings\_user\_id\_fkey FOREIGN KEY (user\_id) REFERENCES auth.users(id)

);

CREATE TABLE public.calendar (

&#x20; id uuid NOT NULL DEFAULT gen\_random\_uuid(),

&#x20; user\_id uuid NOT NULL,

&#x20; date text NOT NULL,

&#x20; book\_title text NOT NULL,

&#x20; deleted boolean DEFAULT false,

&#x20; created\_at timestamp with time zone DEFAULT now(),

&#x20; updated\_at timestamp with time zone DEFAULT now(),

&#x20; book\_id text,

&#x20; CONSTRAINT calendar\_pkey PRIMARY KEY (id),

&#x20; CONSTRAINT calendar\_user\_id\_fkey FOREIGN KEY (user\_id) REFERENCES auth.users(id)

);

