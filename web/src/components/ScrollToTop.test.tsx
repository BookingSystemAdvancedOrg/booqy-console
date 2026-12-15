import { act, render } from "@testing-library/react"
import { MemoryRouter, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ScrollToTop } from "./ScrollToTop"

let go: (to: string) => void = () => {}
function Nav() {
  go = useNavigate()
  return null
}

describe("ScrollToTop", () => {
  const scrollTo = vi.fn()
  beforeEach(() => {
    scrollTo.mockClear()
    vi.stubGlobal("scrollTo", scrollTo)
  })
  afterEach(() => vi.unstubAllGlobals())

  function mount() {
    render(
      <MemoryRouter initialEntries={["/a"]}>
        <ScrollToTop />
        <Nav />
      </MemoryRouter>,
    )
  }

  it("goes to the top on every page change", () => {
    mount()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    act(() => go("/b"))
    expect(scrollTo).toHaveBeenCalledTimes(2)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, left: 0, behavior: "instant" })
  })

  it("leaves a link to an anchor on the page alone", () => {
    mount()
    scrollTo.mockClear()
    act(() => go("/b#sektion"))
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it("does not scroll when only the query string changes", () => {
    mount()
    scrollTo.mockClear()
    act(() => go("/a?filter=1"))
    expect(scrollTo).not.toHaveBeenCalled()
  })
})
