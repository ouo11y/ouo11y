package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// element is what the bridge keeps of one element of an autocaptured click:
// never its text, its classes or its other attribute values (spec section 9).
type element struct {
	tag  string
	id   string // id, accessibility identifier, testID or ph-label
	role string
	nth  int // nth-of-type, 0 when not sent
}

// elements reads the clicked element and its ancestors, innermost first, from
// $elements_chain or from the older $elements array.
func (p props) elements() []element {
	if chain := p.str("$elements_chain"); chain != "" {
		return parseChain(chain)
	}
	var list []map[string]json.RawMessage
	_ = json.Unmarshal(p["$elements"], &list)
	var out []element
	for _, m := range list {
		e := element{tag: cleanTag(rawString(m["tag_name"])), role: rawString(m["attr__role"])}
		e.nth, _ = strconv.Atoi(rawString(m["nth_of_type"]))
		for _, k := range []string{"attr__ph-label", "attr__testID", "attr_id", "attr__id"} {
			e.id = firstString(e.id, rawString(m[k]))
		}
		out = append(out, e)
	}
	return out
}

// chainAttrRe finds where the attributes of a chain element start: the first
// ":" followed by `name="`. A class can hold a ":" of its own (`hover:flex`), and
// so can the name of an HTML attribute (`attr__@click.prevent`, `attr__x-on:click`).
var chainAttrRe = regexp.MustCompile(`^:?(attr_[^"=\s]*|[A-Za-z0-9_-]+)="((?:\\.|[^"\\])*)"`)

// parseChain reads PostHog's $elements_chain: `tag.class.class:name="value"name="value"`
// for each element, joined with ";", with `\"` for a quote in a value. The SDKs do
// not escape a backslash, so a value that ends in one cannot be told from what
// follows: the rest of such a chain is left out, or typed text could pass for a tag.
func parseChain(s string) []element {
	var out []element
	for s != "" {
		// The tag and the classes end at ";" or at the first attribute.
		end := 0
		for end < len(s) && s[end] != ';' && (s[end] != ':' || !chainAttrRe.MatchString(s[end:])) {
			end++
		}
		tag := s[:end]
		if i := strings.IndexAny(tag, `.:"`); i >= 0 {
			tag = tag[:i]
		}
		e := element{tag: cleanTag(tag)}
		for s = s[end:]; ; {
			m := chainAttrRe.FindStringSubmatch(s)
			if m == nil {
				break
			}
			s = s[len(m[0]):]
			v := strings.ReplaceAll(m[2], `\"`, `"`)
			switch m[1] {
			case "attr_id", "attr__id", "attr__testID", "attr__ph-label":
				e.id = firstString(e.id, v)
			case "attr__role":
				e.role = v
			case "nth-of-type":
				e.nth, _ = strconv.Atoi(v)
			}
		}
		out = append(out, e)
		if !strings.HasPrefix(s, ";") {
			break
		}
		s = s[1:]
	}
	return out
}

func cleanTag(s string) string { return truncate(strings.TrimSpace(s), 128) }

var (
	actionableTags  = []string{"a", "button", "input", "select", "textarea", "label", "summary"}
	actionableRoles = []string{"button", "link", "menuitem", "tab", "checkbox", "switch", "option"}
	usableIDRe      = regexp.MustCompile(`^[A-Za-z_][\w-]{0,63}$`)
	longDigitsRe    = regexp.MustCompile(`\d{6}`)
)

// clickTarget drops the elements inside the one a user clicks on purpose, as
// the browser SDK does (signals/clicks.ts): a click on an icon is a click on
// its button.
func clickTarget(els []element) []element {
	for i, e := range els {
		if slices.Contains(actionableTags, e.tag) || slices.Contains(actionableRoles, e.role) {
			return els[i:]
		}
	}
	return els
}

func usableID(id string) bool { return usableIDRe.MatchString(id) && !longDigitsRe.MatchString(id) }

// cssSelector follows the browser SDK's selector (core/selector.ts): tag names,
// ids and nth-of-type. The chain does not say whether a first-of-type element
// has twins, so ":nth-of-type(1)" is left out.
func cssSelector(els []element) string {
	var parts []string
	for _, e := range els[:min(len(els), 6)] {
		part := e.tag
		stop := e.tag == "html" || e.tag == "body"
		if !stop && usableID(e.id) {
			part, stop = e.tag+"#"+e.id, true
		} else if !stop && e.nth > 1 {
			part += ":nth-of-type(" + strconv.Itoa(e.nth) + ")"
		}
		parts = append(parts, part)
		if stop {
			break
		}
	}
	slices.Reverse(parts)
	return strings.Join(parts, " > ")
}

// cleanSelector takes the class names and unusable ids out of a selector
// web-vitals made (`html>body>div.card`).
func cleanSelector(s string) string {
	parts := strings.Split(s, ">")
	for i, p := range parts {
		tag, id, _ := strings.Cut(strings.TrimSpace(p), "#")
		tag, _, _ = strings.Cut(tag, ".")
		id, _, _ = strings.Cut(id, ".")
		if usableID(id) {
			tag += "#" + id
		}
		parts[i] = tag
	}
	return truncate(strings.Join(parts, " > "), 1024)
}

var (
	urlUserRe   = regexp.MustCompile(`(?i)^([a-z][a-z\d+.-]*:)?//[^/@]*@`)
	urlInTextRe = regexp.MustCompile(`(?i)\b(?:https?|wss?|file|blob|[a-z-]+-extension)://[^\s()<>"']+`)
	lineColRe   = regexp.MustCompile(`(?::\d+){1,2}$`)
)

// sanitizeURL applies the browser SDK's default rules (core/url.ts):
// credentials and query values become REDACTED, the fragment is dropped.
func sanitizeURL(s string) string {
	s, _, _ = strings.Cut(s, "#")
	s, query, hasQuery := strings.Cut(s, "?")
	s = urlUserRe.ReplaceAllString(s, "${1}//REDACTED:REDACTED@")
	if hasQuery {
		pairs := strings.Split(query, "&")
		for i, p := range pairs {
			if k, _, ok := strings.Cut(p, "="); ok {
				pairs[i] = k + "=REDACTED"
			}
		}
		s += "?" + strings.Join(pairs, "&")
	}
	return s
}

// sanitizeStack sanitises every URL in a stack text and keeps the :line:column.
func sanitizeStack(s string) string {
	return urlInTextRe.ReplaceAllStringFunc(s, func(u string) string {
		pos := lineColRe.FindString(u)
		return sanitizeURL(strings.TrimSuffix(u, pos)) + pos
	})
}
