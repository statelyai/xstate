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

        impl #impl_generics ::core::convert::From<#ident #ty_generics> for ::xstate::__private::String
        #where_clause
        {
            fn from(state: #ident #ty_generics) -> Self {
                ::xstate::__private::String::from(::xstate::StateKey::key(&state))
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

/// Reads the transition functions of a machine written with the builder.
///
/// Wrap the builder expression in `machine!( .. )`. The macro leaves the
/// code as it is and adds, after every `on_with`, `always_with`,
/// `after_with` and `on_done_with`, the targets it finds in that function:
/// the arguments of `Transition::to(..)` and `Transition::to_all([..])`
/// that are string literals or `StateKey` paths such as `Light::Green`.
///
/// The machine then checks those targets when it is built instead of when
/// the function first returns one, and `to_mermaid()` draws them as arrows.
/// A function that makes a transition any other way, for example from a
/// variable or a helper, is still accepted: what the macro found is drawn
/// and the diagram keeps a note for the rest.
#[proc_macro]
pub fn machine(input: TokenStream) -> TokenStream {
    read_functions(input.into()).into()
}

const FUNCTION_METHODS: [&str; 4] = ["on_with", "always_with", "after_with", "on_done_with"];

/// Copies `stream`, adding a `__targets` call after each method that takes
/// a transition function.
fn read_functions(stream: proc_macro2::TokenStream) -> proc_macro2::TokenStream {
    use proc_macro2::{Group, TokenTree};

    let tokens: Vec<TokenTree> = stream.into_iter().collect();
    let mut out = proc_macro2::TokenStream::new();
    for (at, token) in tokens.iter().enumerate() {
        let TokenTree::Group(group) = token else {
            out.extend([token.clone()]);
            continue;
        };
        let mut copy = Group::new(group.delimiter(), read_functions(group.stream()));
        copy.set_span(group.span());
        out.extend([TokenTree::Group(copy)]);

        let is_call = group.delimiter() == proc_macro2::Delimiter::Parenthesis
            && at >= 2
            && matches!(&tokens[at - 2], TokenTree::Punct(dot) if dot.as_char() == '.')
            && matches!(&tokens[at - 1], TokenTree::Ident(name) if FUNCTION_METHODS.iter().any(|m| name == m));
        if is_call {
            let mut found = Found::default();
            found.read(group.stream());
            let (targets, complete) = (found.targets, found.complete);
            out.extend(quote! { .__targets(::xstate::__private::vec![#(#targets),*], #complete) });
        }
    }
    out
}

/// What one transition function can return, as far as its source shows.
struct Found {
    /// One `vec![..]` of target strings for each transition found.
    targets: Vec<proc_macro2::TokenStream>,
    /// Whether every transition the function makes was understood.
    complete: bool,
}

impl Default for Found {
    fn default() -> Self {
        Self {
            targets: Vec::new(),
            complete: true,
        }
    }
}

impl Found {
    fn read(&mut self, stream: proc_macro2::TokenStream) {
        use proc_macro2::{Delimiter, TokenTree};

        let tokens: Vec<TokenTree> = stream.into_iter().collect();
        let is_colon =
            |t: Option<&TokenTree>| matches!(t, Some(TokenTree::Punct(p)) if p.as_char() == ':');
        let mut at = 0;
        while at < tokens.len() {
            match &tokens[at] {
                TokenTree::Group(group) => self.read(group.stream()),
                // A transition made by a conversion is not visible here.
                TokenTree::Ident(name) if name == "into" || name == "from" => self.complete = false,
                TokenTree::Ident(name) if name == "Transition" => {
                    let method = match (
                        is_colon(tokens.get(at + 1)),
                        is_colon(tokens.get(at + 2)),
                        tokens.get(at + 3),
                    ) {
                        (true, true, Some(TokenTree::Ident(method))) => method.to_string(),
                        _ => String::new(),
                    };
                    let arguments = match tokens.get(at + 4) {
                        Some(TokenTree::Group(group))
                            if group.delimiter() == Delimiter::Parenthesis =>
                        {
                            Some(group.stream())
                        }
                        _ => None,
                    };
                    match (method.as_str(), arguments) {
                        ("stay", Some(_)) => {}
                        ("to", Some(arguments)) => match target(arguments) {
                            Some(target) => self
                                .targets
                                .push(quote! { ::xstate::__private::vec![#target] }),
                            None => self.complete = false,
                        },
                        ("to_all", Some(arguments)) => match list(arguments) {
                            Some(targets) => self
                                .targets
                                .push(quote! { ::xstate::__private::vec![#(#targets),*] }),
                            None => self.complete = false,
                        },
                        _ => self.complete = false,
                    }
                    at += 4;
                }
                _ => {}
            }
            at += 1;
        }
    }
}

/// The target a `Transition::to` argument names, when it is a string
/// literal or a path to a `StateKey`.
fn target(argument: proc_macro2::TokenStream) -> Option<proc_macro2::TokenStream> {
    use proc_macro2::TokenTree;

    let tokens: Vec<TokenTree> = argument.clone().into_iter().collect();
    if let [TokenTree::Literal(literal)] = tokens.as_slice() {
        return literal
            .to_string()
            .starts_with('"')
            .then(|| quote! { ::xstate::__private::String::from(#literal) });
    }
    let is_path = tokens.len() >= 4
        && tokens.iter().all(|token| match token {
            TokenTree::Ident(_) => true,
            TokenTree::Punct(p) => p.as_char() == ':',
            _ => false,
        });
    is_path
        .then(|| quote! { ::xstate::__private::String::from(::xstate::StateKey::key(&#argument)) })
}

/// The targets of a `Transition::to_all([a, b])` argument.
fn list(argument: proc_macro2::TokenStream) -> Option<Vec<proc_macro2::TokenStream>> {
    use proc_macro2::{Delimiter, TokenTree};

    let mut tokens = argument.into_iter();
    let (Some(TokenTree::Group(group)), None) = (tokens.next(), tokens.next()) else {
        return None;
    };
    if group.delimiter() != Delimiter::Bracket {
        return None;
    }
    let mut targets = Vec::new();
    let mut item = proc_macro2::TokenStream::new();
    for token in group.stream() {
        match &token {
            TokenTree::Punct(p) if p.as_char() == ',' => {
                targets.push(target(std::mem::take(&mut item))?);
            }
            _ => item.extend([token]),
        }
    }
    if !item.is_empty() {
        targets.push(target(item)?);
    }
    Some(targets)
}
