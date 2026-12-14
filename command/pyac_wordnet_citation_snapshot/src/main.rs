use std::{fs::File, io::BufReader, path::Path};

use pyac::dictionary::read_volume;
use serde_json::json;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .ok_or("usage: pyac-wordnet-citation-snapshot <pyac-reference.pyac>")?;
    let volume = read_volume(BufReader::new(File::open(Path::new(&path))?))?;
    let entry_count = volume.entries.len();
    let mut entries = Vec::new();
    let mut link_count = 0usize;
    let mut gloss_count = 0usize;

    for entry in volume.entries {
        let links: Vec<_> = entry
            .source_links
            .iter()
            .filter(|link| link.dataset == "wordnet")
            .map(|link| {
                json!({
                    "id": link.identifier,
                    "release": link.release,
                    "relation": link.relation
                })
            })
            .collect();
        if links.is_empty() {
            continue;
        }
        link_count += links.len();

        let glosses: Vec<_> = entry
            .source_glosses
            .iter()
            .filter(|gloss| gloss.dataset == "wordnet")
            .map(|gloss| {
                json!({
                    "id": gloss.identifier,
                    "release": gloss.release,
                    "language": gloss.language,
                    "text": gloss.text
                })
            })
            .collect();
        gloss_count += glosses.len();

        let english_forms: Vec<_> = entry
            .lexical_forms
            .iter()
            .filter(|form| form.language == "en")
            .map(|form| {
                json!({
                    "surface": form.surface,
                    "normalized": form.normalized
                })
            })
            .collect();

        entries.push(json!({
            "key": entry.key,
            "englishForms": english_forms,
            "links": links,
            "glosses": glosses
        }));
    }

    println!(
        "{}",
        serde_json::to_string(&json!({
            "entryCount": entry_count,
            "linkedEntryCount": entries.len(),
            "linkCount": link_count,
            "glossCount": gloss_count,
            "entries": entries
        }))?
    );
    Ok(())
}
