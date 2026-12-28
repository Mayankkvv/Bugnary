#include <iostream>
int marker(int n) {
    std::cout << n;
    return n;
}
bool positive(int x) {
    bool ok = x > 0;
    return ok;
}
void print(bool show, int x) {
    if (!show) {
        int hidden = x;
        return;
    }
    std::cout << x;
}
int add(int x, int y);
int main() {
    int x = 2;
    bool ok = positive(x);
    print(false, x);
    if (ok && positive(x)) {
        int sum = add(marker(x), marker(3));
        print(ok, sum);
    }
    std::cout << '\n';
}
int add(int x, int y) {
    int sum = x + y;
    return marker(sum);
}
