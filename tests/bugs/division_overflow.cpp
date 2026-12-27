int main() {
    // The quotient cannot fit in a signed int.
    int a[] = {-2147483647 - 1};
    int answer = a[0] / -1;
}
