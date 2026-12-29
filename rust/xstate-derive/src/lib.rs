//! Derive macro for [`xstate::EventType`](https://docs.rs/xstate/latest/xstate/trait.EventType.html).

use proc_macro::TokenStream;
use quote::quote;
use syn::ext::IdentExt;
use syn::{parse_macro_input, Data, DeriveInput, Error, LitStr};

/// Implements `EventType` for an enum. Each variant becomes one event type.
///
/// Each variant also gets an `EventKey` constant named in capitals, such as
/// `Event::FILE_ADDED` for `Event::FileAdded`, for states to listen with.
///
/// The event type is the variant name. Change it with
/// `#[event(rename = "file.added")]` on a variant, or with
/// `#[event(rename_all = "camelCase")]` on the enum. `rename_all` accepts
/// `lowercase`, `UPPERCASE`, `camelCase`, `snake_case`,
/// `SCREAMING_SNAKE_CASE`, `kebab-case` and `dot.case`.
#[proc_macro_derive(EventType, attributes(event))]
pub fn derive_event_type(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    expand(input)
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

fn expand(input: DeriveInput) -> syn::Result<proc_macro2::TokenStream> {
    let Data::Enum(data) = &input.data else {
        return Err(Error::new_spanned(
            &input.ident,
            "EventType can only be derived for enums; write one variant per event",
        ));
    };

    let mut rename_all: Option<LitStr> = None;
    for attr in input.attrs.iter().filter(|a| a.path().is_ident("event")) {
        attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("rename_all") {
                rename_all = Some(meta.value()?.parse()?);
                Ok(())
            } else {
                Err(meta.error("expected `rename_all = \"...\"`"))
            }
        })?;
    }
    let case = match &rename_all {
        Some(lit) => Some(Case::parse(lit)?),
        None => None,
    };

    let mut names = Vec::new();
    let mut arms = Vec::new();
    let mut keys = Vec::new();
    for variant in &data.variants {
        let mut rename: Option<LitStr> = None;
        for attr in variant.attrs.iter().filter(|a| a.path().is_ident("event")) {
            attr.parse_nested_meta(|meta| {
                if meta.path.is_ident("rename") {
                    rename = Some(meta.value()?.parse()?);
                    Ok(())
                } else {
                    Err(meta.error("expected `rename = \"...\"`"))
                }
            })?;
        }
        let ident = &variant.ident;
        // `r#type` is the name `type`.
        let bare = ident.unraw().to_string();
        let name = match (rename, case) {
            (Some(lit), _) => lit.value(),
            (None, Some(case)) => case.apply(&bare),
            (None, None) => bare.clone(),
        };
        if names.contains(&name) {
            return Err(Error::new_spanned(
                ident,
                format!("two variants share the event type `{name}`"),
            ));
        }
        arms.push(quote! { Self::#ident { .. } => #name });

        // `Event::Deposit(u32)` gets `Event::DEPOSIT: EventKey<Event, u32>`.
        let key = syn::Ident::new(&Case::ScreamingSnake.apply(&bare), ident.span());
        let doc = format!("Listens for [`{}::{ident}`].", input.ident);
        keys.push(match &variant.fields {
            syn::Fields::Unit => quote! {
                #[doc = #doc]
                pub const #key: ::xstate::EventKey<Self, ()> = ::xstate::EventKey::new(
                    #name,
                    |event| match event {
                        Self::#ident => ::core::option::Option::Some(&()),
                        _ => ::core::option::Option::None,
                    },
                );
            },
            syn::Fields::Unnamed(fields) if fields.unnamed.len() == 1 => {
                let ty = &fields.unnamed[0].ty;
                quote! {
                    #[doc = #doc]
                    pub const #key: ::xstate::EventKey<Self, #ty> = ::xstate::EventKey::new(
                        #name,
                        |event| match event {
                            Self::#ident(payload) => ::core::option::Option::Some(payload),
                            _ => ::core::option::Option::None,
                        },
                    );
                }
            }
            _ => quote! {
                #[doc = #doc]
                pub const #key: ::xstate::EventKey<Self, Self> = ::xstate::EventKey::new(
                    #name,
                    |event| match event {
                        Self::#ident { .. } => ::core::option::Option::Some(event),
                        _ => ::core::option::Option::None,
                    },
                );
            },
        });
        names.push(name);
    }

    let ident = &input.ident;
    let (impl_generics, ty_generics, where_clause) = input.generics.split_for_impl();
    Ok(quote! {
        impl #impl_generics ::xstate::EventType for #ident #ty_generics #where_clause {
            const TYPES: &'static [&'static str] = &[#(#names),*];

            fn event_type(&self) -> &str {
                match self {
                    #(#arms,)*
                }
            }
        }

        impl #impl_generics #ident #ty_generics #where_clause {
            #(#keys)*
        }
    })
}

/// Implements `StateKey` for an enum of state names, so that a misspelled
/// state is a compile error.
///
/// Each variant must be a unit variant. The key is the variant name. Change
/// it with `#[state(rename = "..")]` on a variant or
/// `#[state(rename_all = "camelCase")]` on the enum, as for `EventType`.
#[proc_macro_derive(StateKey, attributes(state))]
pub fn derive_state_key(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    expand_state_key(input)
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

fn expand_state_key(input: DeriveInput) -> syn::Result<proc_macro2::TokenStream> {
    let Data::Enum(data) = &input.data else {
        return Err(Error::new_spanned(
            &input.ident,
            "StateKey can only be derived for enums; write one variant per state",
        ));
    };
    let mut rename_all: Option<LitStr> = None;
    for attr in input.attrs.iter().filter(|a| a.path().is_ident("state")) {
        attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("rename_all") {
                rename_all = Some(meta.value()?.parse()?);
                Ok(())
            } else {
                Err(meta.error("expected `rename_all = \"...\"`"))
            }
        })?;
    }
    let case = match &rename_all {
        Some(lit) => Some(Case::parse(lit)?),
        None => None,
    };

    let mut arms = Vec::new();
    for variant in &data.variants {
        if !matches!(variant.fields, syn::Fields::Unit) {
            return Err(Error::new_spanned(
                variant,
                "a state key variant cannot have fields",
            ));
        }
        let mut rename: Option<LitStr> = None;
        for attr in variant.attrs.iter().filter(|a| a.path().is_ident("state")) {
            attr.parse_nested_meta(|meta| {
                if meta.path.is_ident("rename") {
                    rename = Some(meta.value()?.parse()?);
                    Ok(())
                } else {
                    Err(meta.error("expected `rename = \"...\"`"))
                }
            })?;
        }
        let ident = &variant.ident;
        // `r#type` is the name `type`.
        let bare = ident.unraw().to_string();
        let name = match (rename, case) {
            (Some(lit), _) => lit.value(),
            (None, Some(case)) => case.apply(&bare),
            (None, None) => bare.clone(),
        };
        // A dot separates keys in a path unless a backslash escapes it.
        let bare_dot = name.replace("\\.", "").contains('.');
        if name.is_empty() || name.contains('#') || bare_dot {
            return Err(Error::new_spanned(
                ident,
                "a state key cannot be empty or contain `#` or an unescaped `.`",
            ));
        }
        arms.push(quote! { Self::#ident => #name });
    }

    let ident = &input.ident;
    let (impl_generics, ty_generics, where_clause) = input.generics.split_for_impl();
    Ok(quote! {
        impl #impl_generics ::xstate::StateKey for #ident #ty_generics #where_clause {
            fn key(&self) -> &'static str {
                match self {
                    #(#arms,)*
                }
            }
        }

        impl #impl_generics ::core::convert::From<#ident #ty_generics> for ::std::string::String
        #where_clause
        {
            fn from(state: #ident #ty_generics) -> Self {
                ::xstate::StateKey::key(&state).to_owned()
            }
        }

        impl #impl_generics ::core::convert::AsRef<str> for #ident #ty_generics #where_clause {
            fn as_ref(&self) -> &str {
                ::xstate::StateKey::key(self)
            }
        }
    })
}

#[derive(Clone, Copy)]
enum Case {
    Lower,
    Upper,
    Camel,
    Snake,
    ScreamingSnake,
    Kebab,
    Dot,
}

impl Case {
    fn parse(lit: &LitStr) -> syn::Result<Self> {
        Ok(match lit.value().as_str() {
            "lowercase" => Self::Lower,
            "UPPERCASE" => Self::Upper,
            "camelCase" => Self::Camel,
            "snake_case" => Self::Snake,
            "SCREAMING_SNAKE_CASE" => Self::ScreamingSnake,
            "kebab-case" => Self::Kebab,
            "dot.case" => Self::Dot,
            other => {
                return Err(Error::new_spanned(
                    lit,
                    format!("unknown rename rule `{other}`"),
                ))
            }
        })
    }

    fn apply(self, variant: &str) -> String {
        let words = split_words(variant);
        let lower = |sep: &str| words.join(sep);
        match self {
            Self::Lower => lower(""),
            Self::Upper => lower("").to_uppercase(),
            Self::Snake => lower("_"),
            Self::ScreamingSnake => lower("_").to_uppercase(),
            Self::Kebab => lower("-"),
            Self::Dot => lower("."),
            Self::Camel => {
                let mut out = String::new();
                for (i, word) in words.iter().enumerate() {
                    if i == 0 {
                        out.push_str(word);
                    } else {
                        let mut chars = word.chars();
                        if let Some(first) = chars.next() {
                            out.extend(first.to_uppercase());
                            out.push_str(chars.as_str());
                        }
                    }
                }
                out
            }
        }
    }
}

/// Splits a `PascalCase` identifier into lowercase words.
fn split_words(ident: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for ch in ident.chars() {
        if ch.is_uppercase() || words.is_empty() {
            words.push(String::new());
        }
        words
            .last_mut()
            .expect("a word was just pushed")
            .extend(ch.to_lowercase());
    }
    words
}
